/**
 * Salt okunur DEMO kullanıcısını ve örnek (hayali) verilerle dolu bir demo kuruluşu oluşturur (Erdal, 11.12.2026).
 *
 * Sunucuda:
 *   docker compose -f docker-compose.prod.yml exec api node dist/scripts/demo-yukle.js --telefon 05XXXXXXXXX
 *
 * Seçenekler:
 *   --telefon 05…  Giriş doğrulama kodunun SMS ile gideceği cep telefonu (zorunlu, --eposta ile kod e-postaya da gidebilir).
 *   --eposta …     Demo hesabının kullanıcı adı (varsayılan demo@kvkuyum.com.tr). Telefon yoksa kod bu adrese gider.
 *   --yeniden      Demo kuruluşu ve demo kullanıcısı zaten varsa silip baştan oluşturur.
 *   --sil          Demo kuruluşu ve demo kullanıcısını siler, yenisini oluşturmaz.
 *
 * Kullanıcının şifresi "DEMO"dur. Bu şifre şifre politikasına (en az 10 karakter, harf + rakam) uymaz; yalnızca
 * bu salt okunur hesap için bilerek doğrudan yazılır. Hesap hiçbir şeyi değiştiremediği için şifresini de
 * değiştiremez ve "Şifremi unuttum" ile sıfırlayamaz.
 *
 * Oluşturulanlar: kuruluş (lisans aktif, başvuru formu kapalı), tüm doküman şablonlarından taslak dokümanlar,
 * örnek kişisel veri envanteri, 3 çalışan (2'si farkındalık eğitimini tamamlamış, 1'i tamamlamamış),
 * 3 çalışan + 1 tedarikçi + 1 müşteri ile KVKK gizlilik sözleşmesi, imha sorumlusu ve 2026 Aralık, 2027 Haziran,
 * 2027 Aralık imha planları, 1 cevaplanmış ilgili kişi başvurusu. Kişiler ve kurumlar hayalidir; çalışanlara
 * telefon/e-posta yazılmaz, böylece hiçbir gerçek kişiye SMS veya e-posta gidemez.
 *
 * Tüm işlem tek bir veritabanı işlemi (transaction) içinde yapılır: hata olursa hiçbir şey değişmez.
 */
import { NO_FOREIGN_TRANSFER, NO_RECIPIENTS, ORG_ADMIN_ROLE_KEY, SYSTEM_ROLES } from '@kvkk/shared';
import { and, asc, desc, eq, inArray, like, not, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { AuditService } from '../audit/audit.service';
import { hashPassword } from '../common/crypto';
import { loadConfig } from '../config';
import type { Database } from '../db/db.module';
import * as schema from '../db/schema';
import { DocumentsService } from '../documents/documents.service';
import { TemplatesService } from '../templates/templates.service';
import { normalizeMobile } from '../training/phone';

const {
  auditLogs,
  contracts,
  dataSubjectRequestEvents,
  dataSubjectRequests,
  destructionItems,
  destructionOfficers,
  destructionPlans,
  employees,
  inventoryEntries,
  memberships,
  organizations,
  roles,
  trainers,
  trainingExamAnswers,
  trainingExamAttempts,
  trainingGroups,
  trainingParticipants,
  trainingQuestions,
  trainings,
  users,
} = schema;

export const DEMO_ORG_NAME = 'Örnek Lojistik ve Ticaret A.Ş. (DEMO)';
export const DEMO_EMAIL = 'demo@kvkuyum.com.tr';
export const DEMO_PASSWORD = 'DEMO';
const DEMO_FULL_NAME = 'Demo Kullanıcı';
const TRAINING_NAME = 'KVKK Farkındalık Eğitimi';

export interface DemoOptions {
  email?: string;
  phone?: string | null;
  /** Varsa silip yeniden oluşturur. */
  replace?: boolean;
  /** Yalnızca siler. */
  removeOnly?: boolean;
  log?: (line: string) => void;
}

export class Refused extends Error {}

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

export async function loadDemo(databaseUrl: string, opts: DemoOptions = {}) {
  const log = opts.log ?? ((l: string) => console.log(l));
  const email = (opts.email ?? DEMO_EMAIL).trim().toLowerCase();
  const phone = opts.phone ? normalizeMobile(opts.phone) : null;
  if (opts.phone && !phone) throw new Refused(`Cep telefonu 05XXXXXXXXX biçiminde olmalı: ${opts.phone}`);
  if (!opts.removeOnly && !phone && email === DEMO_EMAIL) {
    throw new Refused(
      `Doğrulama kodunun gideceği yer yok: ${DEMO_EMAIL} adresine e-posta gelmiyor. --telefon 05XXXXXXXXX verin ` +
        '(veya --eposta ile kodu alabileceğiniz bir adres).',
    );
  }

  const pool = new Pool({ connectionString: databaseUrl });
  const db: Database = drizzle(pool, { schema });
  try {
    return await db.transaction(async (tx) => {
      const [existingUser] = await tx
        .select({ id: users.id, readOnly: users.readOnly })
        .from(users)
        .where(sql`lower(${users.email}) = ${email}`);
      if (existingUser && !existingUser.readOnly) {
        throw new Refused(`${email} gerçek (salt okunur olmayan) bir hesaba ait; demo için kullanılamaz.`);
      }
      const existingOrgs = await tx.select({ id: organizations.id }).from(organizations).where(eq(organizations.name, DEMO_ORG_NAME));

      if (existingUser || existingOrgs.length) {
        if (!opts.replace && !opts.removeOnly) {
          throw new Refused('Demo kuruluşu veya demo kullanıcısı zaten var. Silip baştan oluşturmak için --yeniden ekleyin.');
        }
        await removeDemo(tx, existingUser?.id ?? null, existingOrgs.map((o) => o.id));
        log('Mevcut demo kuruluşu ve kullanıcısı silindi.');
      }
      if (opts.removeOnly) return null;

      return await createDemo(tx, email, phone, log);
    });
  } finally {
    await pool.end();
  }
}

async function removeDemo(tx: Tx, userId: string | null, orgIds: string[]) {
  if (orgIds.length) {
    // Katılımcılar çalışanlara kısıtlı (cascade olmayan) anahtarla bağlı; önce gruplar (ve katılımcılar) silinir.
    await tx.delete(trainingGroups).where(inArray(trainingGroups.organizationId, orgIds));
    await tx.delete(organizations).where(inArray(organizations.id, orgIds));
  }
  if (userId) await tx.delete(users).where(eq(users.id, userId));
}

async function createDemo(tx: Tx, email: string, phone: string | null, log: (l: string) => void) {
  const config = loadConfig();
  const audit = new AuditService(tx as unknown as Database);
  const docs = new DocumentsService(tx as unknown as Database, audit, new TemplatesService(tx as unknown as Database, config, audit));

  // --- Kullanıcı ve kuruluş -------------------------------------------------------------------
  const [user] = await tx
    .insert(users)
    .values({ email, fullName: DEMO_FULL_NAME, passwordHash: await hashPassword(DEMO_PASSWORD), phone, readOnly: true })
    .returning({ id: users.id });
  const uid = user.id;

  const [org] = await tx
    .insert(organizations)
    .values({
      name: DEMO_ORG_NAME,
      address: 'Örnek Mah. Deneme Cad. No: 1 Kat: 2 Ataşehir/İstanbul',
      email: 'kvkk@ornek-lojistik.example',
      phone: '0216 000 00 00',
      authorizedPerson: 'Ahmet Örnek',
      taxNumber: '1111111111',
      taxOffice: 'Örnek Vergi Dairesi',
      website: 'www.ornek-lojistik.example',
      verbisNotificationDate: '2026-03-02',
      licenseStatus: 'active',
      licenseExpiresAt: new Date('2036-12-31T20:59:59Z'),
      setupCompletedAt: new Date('2026-09-01T09:00:00+03:00'),
      // Herkese açık başvuru formu kapalı: demo kuruluşa gerçek başvuru gelmesin.
      requestFormEnabled: false,
    })
    .returning({ id: organizations.id });
  const orgId = org.id;
  const createdRoles = await tx
    .insert(roles)
    .values(SYSTEM_ROLES.map((r) => ({ organizationId: orgId, key: r.key, name: r.name, permissions: r.permissions, isSystem: true })))
    .returning({ id: roles.id, key: roles.key });
  // Tüm menüleri görsün diye "Sorumlu + Yönetici"; değişiklikleri AuthGuard reddeder (users.read_only).
  await tx.insert(memberships).values({ userId: uid, organizationId: orgId, roleId: createdRoles.find((r) => r.key === ORG_ADMIN_ROLE_KEY)!.id });
  log(`Demo kuruluşu: ${DEMO_ORG_NAME}`);

  // --- Dokümanlar (taslak) --------------------------------------------------------------------
  const setup = await docs.setupDefaults(orgId, uid);
  // Şablon kataloğu API ilk açıldığında yüklenir; boşsa demo dokümansız kalmasın.
  if (!setup.created.length) throw new Refused('Doküman şablonu bulunamadı; API en az bir kez çalışmış olmalı.');
  log(`Dokümanlar taslak olarak oluşturuldu: ${setup.created.length} doküman.`);

  // --- Kişisel veri envanteri -----------------------------------------------------------------
  const common = {
    organizationId: orgId,
    administrativeMeasures: [
      'Kişisel Veri İşleme Envanteri Hazırlanması',
      'Kurumsal Politikalar (Erişim, Bilgi Güvenliği, Kullanım, Saklama ve İmha vb.)',
      'Gizlilik Taahhütnameleri',
      'Eğitim ve Farkındalık Faaliyetleri (Bilgi Güvenliği ve Kanun)',
    ],
    technicalMeasures: ['Yetki Matrisi', 'Erişim Logları', 'Kullanıcı Hesap Yönetimi', 'Şifreleme', 'Yedekleme', 'Güncel Anti-Virüs Sistemleri'],
    foreignTransfers: NO_FOREIGN_TRANSFER,
    createdBy: uid,
    updatedBy: uid,
  };
  const ik = 'İnsan Kaynakları';
  const ozluk = 'Çalışan Özlük Dosyalarının Yönetimi';
  const inventoryRows: Omit<typeof inventoryEntries.$inferInsert, 'organizationId'>[] = [
    {
      department: ik,
      activity: ozluk,
      dataCategory: 'Kimlik',
      personalData: 'Ad soyad, Doğum tarihi, Doğum yeri, Medeni hali, TC kimlik no',
      purposes: ['Çalışanlar İçin İş Akdi Ve Mevzuattan Kaynaklı Yükümlülüklerin Yerine Getirilmesi', 'Faaliyetlerin Mevzuata Uygun Yürütülmesi'],
      dataSubjectGroups: ['Çalışan'],
      legalBases: ['Kanunlarda açıkça öngörülmesi.', 'Veri sorumlusunun hukuki yükümlülüğünü yerine getirebilmesi için zorunlu olması.'],
      relatedLegislation: '4857 sayılı İş kanunu, 6698 sayılı Kişisel Verilerin Korunması kanunu',
      retentionPeriod: '10 yıl İş ilişkisinin sona ermesinden itibaren',
      recipients: ['Yetkili Kamu Kurum ve Kuruluşları'],
      storageMedium: 'both',
    },
    {
      department: ik,
      activity: ozluk,
      dataCategory: 'İletişim',
      personalData: 'E-posta adresi, İletişim adresi, Telefon no',
      purposes: ['Çalışanlar İçin İş Akdi Ve Mevzuattan Kaynaklı Yükümlülüklerin Yerine Getirilmesi', 'İletişim Faaliyetlerinin Yürütülmesi'],
      dataSubjectGroups: ['Çalışan'],
      legalBases: ['Bir sözleşmenin kurulması veya ifasıyla doğrudan doğruya ilgili olması kaydıyla, sözleşmenin taraflarına ait kişisel verilerin işlenmesinin gerekli olması.'],
      relatedLegislation: '4857 sayılı İş kanunu',
      retentionPeriod: '10 yıl İş ilişkisinin sona ermesinden itibaren',
      recipients: [NO_RECIPIENTS],
      storageMedium: 'digital',
    },
    {
      department: ik,
      activity: ozluk,
      dataCategory: 'Sağlık Bilgileri',
      specialCategoryData: 'İşe giriş sağlık raporu, Kan grubu bilgisi',
      purposes: ['İş Sağlığı / Güvenliği Faaliyetlerinin Yürütülmesi'],
      dataSubjectGroups: ['Çalışan'],
      legalBases: ['Kanunlarda açıkça öngörülmesi.'],
      relatedLegislation: '6331 sayılı İş Sağlığı ve Güvenliği kanunu',
      retentionPeriod: '15 yıl İş ilişkisinin sona ermesinden itibaren',
      recipients: ['Yetkili Kamu Kurum ve Kuruluşları'],
      storageMedium: 'physical',
    },
    {
      department: ik,
      activity: 'Çalışan Adayı Başvurularının Değerlendirilmesi',
      dataCategory: 'Mesleki Deneyim',
      personalData: 'Diploma bilgileri, Özgeçmiş, Sertifikalar',
      purposes: ['Çalışan Adaylarının Başvuru Süreçlerinin Yürütülmesi'],
      dataSubjectGroups: ['Çalışan Adayı'],
      legalBases: ['Bir sözleşmenin kurulması veya ifasıyla doğrudan doğruya ilgili olması kaydıyla, sözleşmenin taraflarına ait kişisel verilerin işlenmesinin gerekli olması.'],
      relatedLegislation: '6698 sayılı Kişisel Verilerin Korunması kanunu',
      retentionPeriod: '6 ay Başvurunun sonuçlanmasından itibaren',
      recipients: [NO_RECIPIENTS],
      storageMedium: 'digital',
    },
    {
      department: 'Muhasebe',
      activity: 'Müşteri Faturalandırma',
      dataCategory: 'Müşteri İşlem',
      personalData: 'Fatura bilgileri, Sipariş bilgisi',
      purposes: ['Finans Ve Muhasebe İşlerinin Yürütülmesi', 'Mal / Hizmet Satış Süreçlerinin Yürütülmesi'],
      dataSubjectGroups: ['Ürün veya Hizmet Alan Kişi'],
      legalBases: ['Kanunlarda açıkça öngörülmesi.', 'Bir sözleşmenin kurulması veya ifasıyla doğrudan doğruya ilgili olması kaydıyla, sözleşmenin taraflarına ait kişisel verilerin işlenmesinin gerekli olması.'],
      relatedLegislation: '6102 sayılı Türk Ticaret kanunu',
      retentionPeriod: '10 yıl Hesap döneminin sonundan itibaren',
      recipients: ['Yetkili Kamu Kurum ve Kuruluşları', 'Tedarikçiler'],
      storageMedium: 'digital',
    },
    {
      department: 'İdari İşler',
      activity: 'Bina Güvenliği ve Kamera Kayıtları',
      dataCategory: 'Fiziksel Mekân Güvenliği',
      personalData: 'Kamera kayıtları, Ziyaretçi giriş çıkış kayıt bilgileri',
      purposes: ['Fiziksel Mekan Güvenliğinin Temini', 'Ziyaretçi Kayıtlarının Oluşturulması Ve Takibi'],
      dataSubjectGroups: ['Çalışan', 'Ziyaretçi'],
      legalBases: ['İlgili kişinin temel hak ve özgürlüklerine zarar vermemek kaydıyla, veri sorumlusunun meşru menfaatleri için veri işlenmesinin zorunlu olması.'],
      relatedLegislation: '6698 sayılı Kişisel Verilerin Korunması kanunu',
      retentionPeriod: '30 gün Kayıt tarihinden itibaren',
      recipients: [NO_RECIPIENTS],
      storageMedium: 'digital',
    },
  ];
  const inv = await tx
    .insert(inventoryEntries)
    .values(inventoryRows.map((r) => ({ ...common, ...r })))
    .returning({
      id: inventoryEntries.id,
      department: inventoryEntries.department,
      activity: inventoryEntries.activity,
      dataCategory: inventoryEntries.dataCategory,
      storageMedium: inventoryEntries.storageMedium,
      retentionPeriod: inventoryEntries.retentionPeriod,
    });
  log(`Kişisel veri envanteri: ${inv.length} satır.`);

  // --- Çalışanlar ------------------------------------------------------------------------------
  // Telefon ve e-posta yazılmaz: hayali kişilere ait numara gerçek birine ait olabilir.
  const emps = await tx
    .insert(employees)
    .values([
      { organizationId: orgId, firstName: 'Ayşe', lastName: 'Yılmaz', hireDate: '2021-03-01' },
      { organizationId: orgId, firstName: 'Mehmet', lastName: 'Demir', hireDate: '2023-06-12' },
      { organizationId: orgId, firstName: 'Zeynep', lastName: 'Kaya', hireDate: '2026-10-01' },
    ])
    .returning({ id: employees.id, firstName: employees.firstName, lastName: employees.lastName, hireDate: employees.hireDate });
  const name = (e: (typeof emps)[number]) => `${e.firstName} ${e.lastName}`;
  log(`Çalışanlar: ${emps.map(name).join(', ')}.`);

  // --- Farkındalık eğitimi --------------------------------------------------------------------
  const trainingNote = await seedTraining(tx, orgId, uid, emps);
  log(trainingNote);

  // --- Sözleşmeler -----------------------------------------------------------------------------
  await tx.insert(contracts).values([
    ...emps.map((e) => ({
      organizationId: orgId,
      partyName: name(e),
      type: 'employee_confidentiality' as const,
      startDate: e.hireDate! < '2026-01-01' ? '2026-01-05' : e.hireDate!,
      status: 'active' as const,
      description: 'Çalışan KVKK gizlilik sözleşmesi (SZL-010 Çalışan Gizlilik Protokolü).',
      createdBy: uid,
      updatedBy: uid,
    })),
    {
      organizationId: orgId,
      partyName: 'Örnek Bilişim Hizmetleri Ltd. Şti.',
      type: 'processor_confidentiality' as const,
      startDate: '2026-02-01',
      endDate: '2027-01-31',
      status: 'active' as const,
      contactName: 'Burak Örnekoğlu',
      contactEmail: 'destek@ornek-bilisim.example',
      description: 'Tedarikçi: bilgi işlem ve yedekleme hizmeti. KVKK gizlilik / veri işleyen sözleşmesi (SZL-020).',
      createdBy: uid,
      updatedBy: uid,
    },
    {
      organizationId: orgId,
      partyName: 'Örnek Gıda Sanayi ve Ticaret A.Ş.',
      type: 'processor_confidentiality' as const,
      startDate: '2026-04-15',
      status: 'active' as const,
      contactName: 'Selin Örnek',
      contactEmail: 'satinalma@ornek-gida.example',
      description: 'Müşteri: lojistik hizmeti verilen firma. KVKK gizlilik sözleşmesi.',
      createdBy: uid,
      updatedBy: uid,
    },
  ]);
  log('Sözleşmeler: 3 çalışan, 1 tedarikçi, 1 müşteri.');

  // --- İmha sorumlusu ve planlar --------------------------------------------------------------
  const [officer] = await tx
    .insert(destructionOfficers)
    .values({
      organizationId: orgId,
      employeeId: emps[0].id,
      fullName: name(emps[0]),
      title: 'İnsan Kaynakları Uzmanı',
      startDate: '2026-01-01',
      createdBy: uid,
    })
    .returning({ id: destructionOfficers.id, fullName: destructionOfficers.fullName });

  const byCategory = (c: string) => inv.find((r) => r.dataCategory === c)!;
  const plans = [
    { title: '2026 Aralık dönemi periyodik imha planı', start: '2026-07-01', end: '2026-12-31', approvedAt: '2026-07-06T10:00:00+03:00', cats: ['Mesleki Deneyim', 'Fiziksel Mekân Güvenliği'] },
    { title: '2027 Haziran dönemi periyodik imha planı', start: '2027-01-01', end: '2027-06-30', approvedAt: '2026-12-08T10:00:00+03:00', cats: ['Mesleki Deneyim', 'Fiziksel Mekân Güvenliği', 'Kimlik'] },
    { title: '2027 Aralık dönemi periyodik imha planı', start: '2027-07-01', end: '2027-12-31', approvedAt: '2026-12-08T10:15:00+03:00', cats: ['Mesleki Deneyim', 'Fiziksel Mekân Güvenliği', 'Müşteri İşlem'] },
  ];
  for (const p of plans) {
    const decided = new Date(p.approvedAt);
    const [plan] = await tx
      .insert(destructionPlans)
      .values({
        organizationId: orgId,
        title: p.title,
        periodStart: p.start,
        periodEnd: p.end,
        description: 'Kişisel Verileri Saklama ve İmha Politikası (POL-020) gereği 6 aylık periyodik imha.',
        status: 'approved',
        approverId: uid,
        requestedBy: uid,
        requestedAt: new Date(decided.getTime() - 2 * 24 * 3600 * 1000),
        decisionNote: 'Uygundur.',
        decidedAt: decided,
        decidedBy: uid,
        createdBy: uid,
        createdAt: new Date(decided.getTime() - 3 * 24 * 3600 * 1000),
      })
      .returning({ id: destructionPlans.id });
    await tx.insert(destructionItems).values(
      p.cats.map((c) => {
        const row = byCategory(c);
        const digital = row.storageMedium !== 'physical';
        return {
          organizationId: orgId,
          planId: plan.id,
          inventoryEntryId: row.id,
          dataDescription: `${row.department} / ${row.activity} / ${row.dataCategory}`,
          storageMedium: row.storageMedium,
          retentionPeriod: row.retentionPeriod,
          plannedDate: p.end,
          operationType: digital ? ('deletion' as const) : ('destruction' as const),
          method: digital ? 'Saklama süresi dolan kayıtların sistemden geri döndürülemez şekilde silinmesi' : 'Evrak imha makinesinde yok etme',
          officerId: officer.id,
          officerName: officer.fullName,
          createdBy: uid,
        };
      }),
    );
  }
  log(`İmha planları: ${plans.map((p) => p.title).join('; ')} (Yönetici onaylı).`);

  // --- İlgili kişi başvurusu (cevaplanmış) ----------------------------------------------------
  const [dsr] = await tx
    .insert(dataSubjectRequests)
    .values({
      organizationId: orgId,
      number: 1,
      channel: 'web_form',
      fullName: 'Hakan Aydın',
      email: 'hakan.aydin@ornek-eposta.example',
      relationship: 'former_employee',
      relationshipDetail: '2019 - 2022',
      responseMethod: 'email',
      items: [{ no: 1 }, { no: 2 }],
      description: 'Eski çalışanınız olarak, hakkımda hangi kişisel verilerin hangi amaçlarla işlendiğini öğrenmek istiyorum.',
      status: 'answered',
      receivedAt: new Date('2026-11-03T14:20:00+03:00'),
      targetDate: '2026-11-23',
      legalDueDate: '2026-12-03',
      answeredOn: '2026-11-12',
      answerOutcome: 'accepted',
      answerMethod: 'email',
      answerSummary:
        'Başvuru sahibine, iş ilişkisi sona erdiği için özlük dosyasındaki kimlik, iletişim ve özlük verilerinin 4857 sayılı ' +
        'İş Kanunu gereği 10 yıl süreyle saklandığı, bu verilerin yalnızca yasal yükümlülükler için işlendiği ve yetkili ' +
        'kamu kurumları dışında kimseyle paylaşılmadığı bildirilmiştir.',
      answerRecordedAt: new Date('2026-11-12T11:05:00+03:00'),
      answerRecordedBy: uid,
      createdAt: new Date('2026-11-03T14:20:00+03:00'),
    })
    .returning({ id: dataSubjectRequests.id });
  await tx.insert(dataSubjectRequestEvents).values([
    { requestId: dsr.id, kind: 'received', note: 'Başvuru online formdan alındı.', createdAt: new Date('2026-11-03T14:20:00+03:00') },
    { requestId: dsr.id, kind: 'status_changed', note: 'İncelemeye alındı.', userId: uid, createdAt: new Date('2026-11-04T09:30:00+03:00') },
    { requestId: dsr.id, kind: 'answered', note: 'Cevap e-posta ile gönderildi; talep kabul edildi.', userId: uid, createdAt: new Date('2026-11-12T11:05:00+03:00') },
  ]);
  log('İlgili kişi başvurusu: B-0001 (cevaplandı).');

  await tx.insert(auditLogs).values({ action: 'demo.loaded', organizationId: orgId, userId: uid, entityType: 'organization', entityId: orgId });
  return { organizationId: orgId, userId: uid, email, phone, documents: setup.created.length };
}

/**
 * Demo kuruluşa "KVKK Farkındalık Eğitimi" grubu açar: ilk iki çalışan eğitimi tamamlamış (ön test + başarılı son
 * test), üçüncüsüne gönderilmiş ama henüz başlamamış.
 */
async function seedTraining(
  tx: Tx,
  orgId: string,
  uid: string,
  emps: { id: string; firstName: string; lastName: string }[],
): Promise<string> {
  // Yayındaki eğitim tercih edilir; "(eski)" adlı eski sürüm kullanılmaz.
  const [training] = await tx
    .select({ id: trainings.id, name: trainings.name, passScore: trainings.passScore })
    .from(trainings)
    .where(and(like(trainings.name, `${TRAINING_NAME}%`), not(like(trainings.name, '%(eski)%'))))
    .orderBy(desc(sql`${trainings.status} = 'active'`), asc(trainings.createdAt))
    .limit(1);
  if (!training) return `Eğitim atlanıyor: "${TRAINING_NAME}" adında eğitim yok.`;

  const [trainer] = await tx
    .select({ id: trainers.id })
    .from(trainers)
    .where(eq(trainers.isActive, true))
    .orderBy(asc(trainers.createdAt))
    .limit(1);
  const sentAt = new Date('2026-11-17T10:00:00+03:00');
  const [group] = await tx
    .insert(trainingGroups)
    .values({
      organizationId: orgId,
      trainingId: training.id,
      name: '2026 KVKK Farkındalık Eğitimi',
      trainerId: trainer?.id ?? null,
      assignedAt: sentAt,
      createdBy: uid,
      createdAt: new Date('2026-11-16T15:00:00+03:00'),
    })
    .returning({ id: trainingGroups.id });

  const questions = await tx
    .select({ id: trainingQuestions.id, testType: trainingQuestions.testType, correct: trainingQuestions.correctOption, points: trainingQuestions.points })
    .from(trainingQuestions)
    .where(eq(trainingQuestions.trainingId, training.id))
    .orderBy(asc(trainingQuestions.sortOrder));

  const results = [
    { emp: emps[0], startedAt: '2026-11-18T09:12:00+03:00', completedAt: '2026-11-18T10:05:00+03:00', pre: 60, post: 90 },
    { emp: emps[1], startedAt: '2026-11-20T14:02:00+03:00', completedAt: '2026-11-20T15:01:00+03:00', pre: 50, post: 80 },
  ];
  for (const r of results) {
    const started = new Date(r.startedAt);
    const completed = new Date(r.completedAt);
    const [p] = await tx
      .insert(trainingParticipants)
      .values({
        groupId: group.id,
        employeeId: r.emp.id,
        sentAt,
        startedAt: started,
        completedAt: completed,
        topicsCompletedAt: new Date(completed.getTime() - 5 * 60 * 1000),
        createdAt: sentAt,
      })
      .returning({ id: trainingParticipants.id });
    for (const [testType, target, at] of [
      ['pre', r.pre, new Date(started.getTime() + 4 * 60 * 1000)],
      ['post', r.post, completed],
    ] as const) {
      const qs = questions.filter((q) => q.testType === testType);
      // Hedef puana ulaşana kadar sorular doğru, kalanlar yanlış cevaplanır; not cevaplardan hesaplanır.
      let score = 0;
      const answers = qs.map((q) => {
        const correct = score + q.points <= target;
        if (correct) score += q.points;
        const wrong = (['A', 'B', 'C', 'D'] as const).find((o) => o !== q.correct)!;
        return { questionId: q.id, answer: correct ? q.correct : wrong, isCorrect: correct, points: correct ? q.points : 0 };
      });
      if (!qs.length) score = target;
      const [attempt] = await tx
        .insert(trainingExamAttempts)
        .values({
          participantId: p.id,
          testType,
          score,
          passed: testType === 'post' ? score >= training.passScore : null,
          completedAt: at,
        })
        .returning({ id: trainingExamAttempts.id });
      if (answers.length) await tx.insert(trainingExamAnswers).values(answers.map((a) => ({ ...a, attemptId: attempt.id })));
    }
  }
  await tx.insert(trainingParticipants).values({ groupId: group.id, employeeId: emps[2].id, sentAt, createdAt: sentAt });
  return (
    `Farkındalık eğitimi: "${training.name}" grubu; ${results.map((r) => `${r.emp.firstName} ${r.emp.lastName}`).join(' ve ')} ` +
    `tamamladı, ${emps[2].firstName} ${emps[2].lastName} tamamlamadı.` +
    (trainer ? '' : ' (Aktif eğitimci olmadığı için grupta eğitimci yok.)')
  );
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const arg = (flag: string) => {
    const i = args.indexOf(flag);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL tanımlı değil');
  const removeOnly = args.includes('--sil');
  loadDemo(url, { phone: arg('--telefon'), email: arg('--eposta'), replace: args.includes('--yeniden'), removeOnly })
    .then((r) => {
      if (!r) {
        console.log('Demo kuruluşu ve demo kullanıcısı silindi.');
        return;
      }
      console.log(
        `\nTamamlandı. Giriş: kullanıcı adı ${r.email}, şifre ${DEMO_PASSWORD}. ` +
          `Doğrulama kodu ${r.phone ? `${r.phone.slice(0, 4)} *** ** ${r.phone.slice(-2)} numarasına SMS ile` : `${r.email} adresine`} gider.`,
      );
    })
    .catch((err) => {
      console.error(err instanceof Refused ? `YÜKLENMEDİ: ${err.message}` : err);
      process.exitCode = 1;
    });
}
