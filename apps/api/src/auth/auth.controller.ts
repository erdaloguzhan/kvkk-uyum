import { randomUUID } from 'node:crypto';
import { Body, Controller, Get, HttpCode, Logger, Post, Req } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { AuditMode } from '../audit/audit.interceptor';
import { passwordSchema } from '../common/password-policy';
import { AllowReadOnly, AppRequest, AuthUser, clientInfo, CurrentUser, Public } from '../common/request-context';
import { ZodPipe } from '../common/zod.pipe';
import { AuthService } from './auth.service';
import { CaptchaService } from './captcha.service';
import { PasswordResetService, RESET_CODE_TTL_MS } from './password-reset.service';

const loginBody = z.object({
  email: z.email().max(254),
  password: z.string().min(1).max(128),
  /** Yalnızca DEMO hesabında: ziyaretçinin doğrulama kodunu alacağı kendi cep telefonu. */
  phone: z.string().max(30).optional(),
  captchaToken: z.string().max(2000).optional(),
});
const verifyBody = z.object({ challengeId: z.uuid(), code: z.string().regex(/^\d{6}$/) });
const refreshBody = z.object({ refreshToken: z.string().min(1).max(200) });
const resetRequestBody = z.object({ email: z.email().max(254), captchaToken: z.string().max(2000).optional() });
const changePasswordBody = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: passwordSchema,
});
const resetConfirmBody = z.object({ token: z.string().min(1).max(200), password: passwordSchema });
const resetCodeBody = z.object({ challengeId: z.uuid(), code: z.string().regex(/^\d{6}$/), password: passwordSchema });
const resetInfoBody = z.object({ token: z.string().min(1).max(200) });

// Kimlik doğrulama uç noktaları için sıkı hız sınırı: dakikada 10 istek.
const AUTH_THROTTLE = { default: { limit: 10, ttl: 60_000 } };

@Controller('auth')
export class AuthController {
  private readonly logger = new Logger(AuthController.name);

  constructor(
    private readonly auth: AuthService,
    private readonly captcha: CaptchaService,
    private readonly passwordReset: PasswordResetService,
  ) {}

  /** Giriş ve şifre sıfırlama formları için bot koruması sorusu (iş kanıtı). */
  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @AuditMode('skip')
  @Get('captcha')
  captchaChallenge() {
    return this.captcha.createChallenge();
  }

  @Public()
  @Throttle(AUTH_THROTTLE)
  @Post('login')
  @HttpCode(200)
  async login(@Req() req: AppRequest, @Body(new ZodPipe(loginBody)) body: z.infer<typeof loginBody>) {
    const client = clientInfo(req);
    await this.captcha.verify(body.captchaToken);
    return this.auth.login(body, client);
  }

  @Public()
  @Throttle(AUTH_THROTTLE)
  @Post('verify')
  @HttpCode(200)
  verify(@Req() req: AppRequest, @Body(new ZodPipe(verifyBody)) body: z.infer<typeof verifyBody>) {
    return this.auth.verifyCode(body, clientInfo(req));
  }

  @Public()
  @Throttle(AUTH_THROTTLE)
  @AuditMode('skip')
  @Post('refresh')
  @HttpCode(200)
  refresh(@Body(new ZodPipe(refreshBody)) body: z.infer<typeof refreshBody>) {
    return this.auth.refresh(body.refreshToken);
  }

  @Public()
  @Throttle(AUTH_THROTTLE)
  @Post('password-reset/request')
  @HttpCode(202)
  async requestReset(
    @Req() req: AppRequest,
    @Body(new ZodPipe(resetRequestBody)) body: z.infer<typeof resetRequestBody>,
  ) {
    const client = clientInfo(req);
    await this.captcha.verify(body.captchaToken);
    // Yanıt e-postanın ve SMS'in gönderilmesini beklemez: kayıtlı ve kayıtsız adresler aynı sürede yanıtlanır,
    // yanıt süresinden adresin sistemde olup olmadığı anlaşılamaz. SMS kodunun kimliği her durumda döner.
    const challengeId = randomUUID();
    void this.passwordReset
      .request(body.email, client, challengeId)
      .catch((err) => this.logger.error(`Şifre sıfırlama e-postası gönderilemedi: ${err}`));
    return { challengeId, expiresInSeconds: RESET_CODE_TTL_MS / 1000 };
  }

  /** "Şifremi unuttum": cep telefonuna SMS ile gelen kodla yeni şifre belirleme. */
  @Public()
  @Throttle(AUTH_THROTTLE)
  @Post('password-reset/confirm-code')
  @HttpCode(204)
  async confirmResetCode(@Req() req: AppRequest, @Body(new ZodPipe(resetCodeBody)) body: z.infer<typeof resetCodeBody>) {
    await this.passwordReset.confirmCode(body, clientInfo(req));
  }

  /** Şifre belirleme penceresindeki hitap: bağlantıdaki koda ait kişinin adı ve rolü. */
  @Public()
  @Throttle(AUTH_THROTTLE)
  @Post('password-reset/info')
  @HttpCode(200)
  resetInfo(@Body(new ZodPipe(resetInfoBody)) body: z.infer<typeof resetInfoBody>) {
    return this.passwordReset.info(body.token);
  }

  @Public()
  @Throttle(AUTH_THROTTLE)
  @Post('password-reset/confirm')
  @HttpCode(204)
  async confirmReset(
    @Req() req: AppRequest,
    @Body(new ZodPipe(resetConfirmBody)) body: z.infer<typeof resetConfirmBody>,
  ) {
    await this.passwordReset.confirm(body.token, body.password, clientInfo(req));
  }

  @Post('logout')
  @AllowReadOnly()
  @HttpCode(204)
  async logout(
    @Req() req: AppRequest,
    @CurrentUser() user: AuthUser,
    @Body(new ZodPipe(refreshBody)) body: z.infer<typeof refreshBody>,
  ) {
    await this.auth.logout(body.refreshToken, user.id, clientInfo(req));
  }

  @Throttle(AUTH_THROTTLE)
  @Post('change-password')
  @HttpCode(200)
  changePassword(
    @Req() req: AppRequest,
    @CurrentUser() user: AuthUser,
    @Body(new ZodPipe(changePasswordBody)) body: z.infer<typeof changePasswordBody>,
  ) {
    return this.auth.changePassword(user.id, body, clientInfo(req));
  }

  @Get('me')
  me(@CurrentUser() user: AuthUser) {
    return this.auth.me(user.id);
  }
}
