import { BadRequestException, Inject, Injectable, Logger } from '@nestjs/common';
import { and, count, eq, gt, isNull, ne, sql } from 'drizzle-orm';
import { AuditService } from '../audit/audit.service';
import { generateNumericCode, generateToken, hashPassword, safeEqualHex, sha256 } from '../common/crypto';
import { AppConfig, CONFIG } from '../config';
import { Database, InjectDb } from '../db/db.module';
import { passwordResetCodes, passwordResetTokens, refreshTokens, users } from '../db/schema';
import { accountRoleLabel, salutation, SYSTEM_NAME } from './account-label';
import { MailDeliveryError, MailerService } from './mailer.service';
import { SmsService } from './sms.service';

const RESET_TTL_MS = 60 * 60 * 1000;
const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const RESET_CODE_TTL_MS = 10 * 60 * 1000;
const MAX_CODE_ATTEMPTS = 5;
/** Bir hesaba gönderilebilecek sıfırlama SMS'i: SMS yağdırmayı ve faturanın şişmesini önler. */
const CODES_PER_10_MIN = 3;
const CODES_PER_DAY = 10;

@Injectable()
export class PasswordResetService {
  private readonly logger = new Logger(PasswordResetService.name);

  constructor(
    @InjectDb() private readonly db: Database,
    private readonly mailer: MailerService,
    private readonly sms: SmsService,
    private readonly audit: AuditService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  /**
   * Kullanıcı yoksa da aynı yanıt döner (e-posta adresi sızdırılmaz). E-postaya sıfırlama bağlantısı gider;
   * cep telefonu kayıtlıysa ayrıca SMS ile 6 haneli kod gönderilir (Erdal, 29.10.2026: e-posta gereksiz
   * klasörüne düşebiliyor). Kod, `challengeId` kimliğiyle saklanır; kimlik istek yanıtında kullanıcıya her
   * durumda döndüğü için telefonun kayıtlı olup olmadığı anlaşılamaz.
   */
  async request(email: string, client: { ip: string | null; userAgent: string | null }, challengeId?: string) {
    const [user] = await this.db
      .select({
        id: users.id,
        email: users.email,
        fullName: users.fullName,
        phone: users.phone,
        isActive: users.isActive,
        readOnly: users.readOnly,
      })
      .from(users)
      .where(sql`lower(${users.email}) = lower(${email.trim()})`);
    // Salt okunur (DEMO) hesabın şifresi sıfırlanamaz; yanıt diğer hesaplarla aynıdır.
    if (!user?.isActive || user.readOnly) return;

    const token = await this.createToken(user.id, RESET_TTL_MS);
    const viaSms = challengeId ? await this.sendSmsCode(user, challengeId) : false;
    await this.mailer.send({
      to: user.email,
      subject: `${SYSTEM_NAME} şifre sıfırlama`,
      text:
        `${salutation(user.fullName)}\n\n${await this.accountPhrase(user.id)} şifresini sıfırlamak için aşağıdaki bağlantıyı açın:\n${this.link(token)}\n\n` +
        'Bağlantı 1 saat geçerlidir.' +
        (viaSms ? ' Cep telefonunuza SMS ile gelen kodla da sıfırlayabilirsiniz.' : '') +
        '\n\nBu isteği siz yapmadıysanız bu e-postayı dikkate almayın.',
    });
    await this.audit.record({
      action: 'auth.password_reset_requested',
      userId: user.id,
      metadata: { channel: viaSms ? 'sms+email' : 'email' },
      ...client,
    });
  }

  /** SMS ile sıfırlama kodu gönderir; telefon yoksa, sınır aşıldıysa veya SMS gönderilemezse false. */
  private async sendSmsCode(user: { id: string; phone: string | null }, challengeId: string) {
    if (!user.phone || !this.sms.available) return false;
    const now = Date.now();
    const [recent] = await this.db
      .select({ day: count(), short: sql<number>`count(*) filter (where ${passwordResetCodes.createdAt} > ${new Date(now - 10 * 60 * 1000)})` })
      .from(passwordResetCodes)
      .where(and(eq(passwordResetCodes.userId, user.id), gt(passwordResetCodes.createdAt, new Date(now - 24 * 60 * 60 * 1000))));
    if (Number(recent.short) >= CODES_PER_10_MIN || recent.day >= CODES_PER_DAY) return false;

    // Önceki kodlar geçersiz olur: aynı anda birden çok kod üzerinde deneme yapılamaz.
    await this.db
      .update(passwordResetCodes)
      .set({ consumedAt: new Date() })
      .where(and(eq(passwordResetCodes.userId, user.id), isNull(passwordResetCodes.consumedAt)));
    const code = generateNumericCode();
    await this.db
      .insert(passwordResetCodes)
      .values({ id: challengeId, userId: user.id, codeHash: sha256(code), expiresAt: new Date(now + RESET_CODE_TTL_MS) });
    try {
      await this.sms.send({
        to: user.phone,
        text: `KVK Uyum şifre sıfırlama kodunuz: ${code}\nKod 10 dakika geçerlidir, kimseyle paylaşmayın. Bu isteği siz yapmadıysanız dikkate almayın.`,
      });
      return true;
    } catch (err) {
      // SMS gönderilemezse e-postadaki bağlantı yine geçerlidir.
      this.logger.error(`Şifre sıfırlama kodu SMS ile gönderilemedi: ${err}`);
      return false;
    }
  }

  /** SMS kodu ile şifre sıfırlama. */
  async confirmCode(
    input: { challengeId: string; code: string; password: string },
    client: { ip: string | null; userAgent: string | null },
  ) {
    const invalid = () => new BadRequestException('Kod hatalı veya süresi dolmuş');
    const [challenge] = await this.db.select().from(passwordResetCodes).where(eq(passwordResetCodes.id, input.challengeId));
    if (!challenge || challenge.consumedAt || challenge.expiresAt < new Date() || challenge.attempts >= MAX_CODE_ATTEMPTS) {
      throw invalid();
    }
    if (!safeEqualHex(sha256(input.code), challenge.codeHash)) {
      await this.db
        .update(passwordResetCodes)
        .set({ attempts: sql`${passwordResetCodes.attempts} + 1` })
        .where(eq(passwordResetCodes.id, challenge.id));
      await this.audit.record({ action: 'auth.password_reset_code_failed', userId: challenge.userId, ...client });
      throw invalid();
    }
    // Kodun yalnızca bir kez kullanılabilmesi için koşullu güncelleme.
    const consumed = await this.db
      .update(passwordResetCodes)
      .set({ consumedAt: new Date() })
      .where(and(eq(passwordResetCodes.id, challenge.id), isNull(passwordResetCodes.consumedAt)))
      .returning({ id: passwordResetCodes.id });
    if (consumed.length === 0) throw invalid();
    const [user] = await this.db
      .select({ isActive: users.isActive, readOnly: users.readOnly })
      .from(users)
      .where(eq(users.id, challenge.userId));
    if (!user?.isActive || user.readOnly) throw invalid();

    await this.setPassword(challenge.userId, input.password);
    await this.audit.record({ action: 'auth.password_changed', userId: challenge.userId, metadata: { via: 'sms' }, ...client });
  }

  /**
   * Yeni hesaba şifre oluşturma bağlantısı gönderir (kuruluşa davet, platform yöneticisi tarafından
   * kuruluş açılması veya ilk platform yöneticisi). Şifre e-postayla gönderilmez; kullanıcı bağlantıyla
   * kendi şifresini oluşturur.
   *
   * `replacePending` (yeniden gönderme): e-posta gittikten sonra önceki bağlantılar geçersiz olur. E-posta
   * gönderilemezse yeni bağlantı silinir ve öncekiler geçerli kalır.
   */
  async sendInvite(
    user: { id: string; email: string; fullName?: string | null },
    organizationName: string | null,
    opts: { subject?: string; intro?: string; replacePending?: boolean } = {},
  ) {
    const token = await this.createToken(user.id, INVITE_TTL_MS);
    const tokenHash = sha256(token);
    const greeting = `${salutation(user.fullName)}\n\n`;
    const intro =
      opts.intro ??
      (organizationName
        ? `${organizationName} için KVK Uyum Yönetim Sistemi hesabınız oluşturuldu.`
        : 'KVK Uyum Yönetim Sistemi hesabınız oluşturuldu.');
    try {
      await this.mailer.send({
        to: user.email,
        subject: opts.subject ?? `${SYSTEM_NAME} hesabınız oluşturuldu`,
        text:
          `${greeting}${intro}\n\n` +
          `Şifrenizi oluşturmak için aşağıdaki bağlantıyı açın:\n${this.link(token)}\n\n` +
          `Bağlantı 7 gün geçerlidir. Kullanıcı adınız bu e-posta adresidir: ${user.email}\n`,
      });
    } catch (err) {
      await this.db.delete(passwordResetTokens).where(eq(passwordResetTokens.tokenHash, tokenHash));
      if (opts.replacePending && err instanceof MailDeliveryError) {
        throw new MailDeliveryError(`${err.reason} (önceki bağlantı geçerliliğini koruyor)`, err.cause);
      }
      throw err;
    }
    if (opts.replacePending) {
      await this.db
        .update(passwordResetTokens)
        .set({ usedAt: new Date() })
        .where(
          and(eq(passwordResetTokens.userId, user.id), isNull(passwordResetTokens.usedAt), ne(passwordResetTokens.tokenHash, tokenHash)),
        );
    }
    await this.smsInviteNotice(user.id);
  }

  /**
   * Şifre belirleme penceresindeki hitap için: bağlantıdaki kod geçerliyse kişinin adı ve rolü döner.
   * Kodu bilen zaten hesabın sahibidir; geçersiz kodda ayrıntı verilmez.
   */
  async info(token: string) {
    const [row] = await this.db
      .select({ userId: users.id, fullName: users.fullName })
      .from(passwordResetTokens)
      .innerJoin(users, eq(users.id, passwordResetTokens.userId))
      .where(
        and(
          eq(passwordResetTokens.tokenHash, sha256(token)),
          isNull(passwordResetTokens.usedAt),
          gt(passwordResetTokens.expiresAt, new Date()),
          eq(users.isActive, true),
        ),
      );
    if (!row) throw new BadRequestException('Kod geçersiz veya süresi dolmuş');
    return { fullName: row.fullName, roleLabel: await accountRoleLabel(this.db, row.userId) };
  }

  /**
   * Davet e-postası gereksiz klasörüne düşebildiği için (Hotmail, 28.10.2026) cep telefonu kayıtlıysa SMS ile
   * haber verilir. Bağlantı SMS'te gönderilmez; SMS gönderilemezse davet yine geçerlidir.
   */
  private async smsInviteNotice(userId: string) {
    const [user] = await this.db.select({ fullName: users.fullName, phone: users.phone }).from(users).where(eq(users.id, userId));
    if (!user?.phone || !this.sms.available) return;
    try {
      await this.sms.send({
        to: user.phone,
        text:
          `Sayın ${user.fullName}, KVK Uyum Yönetim Sistemi hesabınız oluşturuldu. Şifre oluşturma bağlantısı e-posta ` +
          'adresinize gönderildi. Gelen kutunuzda yoksa Gereksiz/Spam klasörüne bakın.',
      });
    } catch (err) {
      this.logger.error(`Davet SMS'i gönderilemedi: ${err}`);
    }
  }

  /** "KVK Uyum Yönetim Sistemi KVKK Sorumlusu hesabınızın" gibi; rol yoksa yalnızca sistem adı. */
  private async accountPhrase(userId: string) {
    const role = await accountRoleLabel(this.db, userId);
    return `${SYSTEM_NAME} ${role ? `${role} ` : ''}hesabınızın`;
  }

  /** Kullanıcının bekleyen (kullanılmamış) şifre bağlantılarını geçersiz kılar; yeniden davet öncesi çağrılır. */
  async revokePending(userId: string) {
    await this.db
      .update(passwordResetTokens)
      .set({ usedAt: new Date() })
      .where(and(eq(passwordResetTokens.userId, userId), isNull(passwordResetTokens.usedAt)));
  }

  private link(token: string) {
    return `${this.config.appUrl}/sifre-belirle?kod=${encodeURIComponent(token)}`;
  }

  async confirm(token: string, newPassword: string, client: { ip: string | null; userAgent: string | null }) {
    const now = new Date();
    const [used] = await this.db
      .update(passwordResetTokens)
      .set({ usedAt: now })
      .where(
        and(
          eq(passwordResetTokens.tokenHash, sha256(token)),
          isNull(passwordResetTokens.usedAt),
          gt(passwordResetTokens.expiresAt, now),
        ),
      )
      .returning({ userId: passwordResetTokens.userId });
    if (!used) throw new BadRequestException('Kod geçersiz veya süresi dolmuş');

    await this.setPassword(used.userId, newPassword);
    await this.audit.record({ action: 'auth.password_changed', userId: used.userId, ...client });
  }

  /**
   * Yeni şifreyi kaydeder. Tüm açık oturumlar kapatılır (erişim belirteçleri de hemen geçersiz olur) ve bekleyen
   * diğer sıfırlama bağlantıları ile SMS kodları kullanılamaz hale gelir.
   */
  private async setPassword(userId: string, password: string) {
    const now = new Date();
    await this.db
      .update(users)
      .set({ passwordHash: await hashPassword(password), failedLoginCount: 0, lockedUntil: null, sessionsRevokedAt: now })
      .where(eq(users.id, userId));
    await this.db
      .update(refreshTokens)
      .set({ revokedAt: now })
      .where(and(eq(refreshTokens.userId, userId), isNull(refreshTokens.revokedAt)));
    await this.revokePending(userId);
    await this.db
      .update(passwordResetCodes)
      .set({ consumedAt: now })
      .where(and(eq(passwordResetCodes.userId, userId), isNull(passwordResetCodes.consumedAt)));
  }

  private async createToken(userId: string, ttlMs: number) {
    const token = generateToken();
    await this.db.insert(passwordResetTokens).values({
      userId,
      tokenHash: sha256(token),
      expiresAt: new Date(Date.now() + ttlMs),
    });
    return token;
  }
}
