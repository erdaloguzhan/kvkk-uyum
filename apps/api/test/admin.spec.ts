import { INestApplication } from '@nestjs/common';
import { DOCUMENT_TEMPLATES, ORGANIZATION_PLACEHOLDERS } from '@kvkk/shared';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';
import PizZip from 'pizzip';
import request from 'supertest';
import { templateTags, UNSUPPORTED_PLACEHOLDERS } from '../src/documents/template-renderer';
import { MailDeliveryError, MailerService, mailFailureReason, textToHtml } from '../src/auth/mailer.service';
import { and, eq } from 'drizzle-orm';
import { Database, DB } from '../src/db/db.module';
import { auditLogs, employees, organizations, portalLoginCodes, users } from '../src/db/schema';
import { phoneHash } from '../src/training/phone';
import { MembersService } from '../src/members/members.service';
import { TemplatesService } from '../src/templates/templates.service';
import {
  createApp,
  createOrg,
  extractCode,
  lastMailTo,
  lastSmsTo,
  login,
  makePlatformAdmin,
  addMember,
  PASSWORD,
  registerAndLogin,
  uniqueEmail,
} from './helpers';

const CONTENT_DIR = path.resolve(__dirname, '../../../content');
const BASE_DOCX = readFileSync(path.join(CONTENT_DIR, 'formlar/FRM-010 Veri Sahibi Başvuru Formu.docx'));

const PROFILE = {
  name: 'Yeni Müşteri Ltd. Şti.',
  address: 'Cumhuriyet Cad. No:5 Konak/İzmir',
  phone: '+90 232 000 00 00',
  taxNumber: '9876543210',
};

/** Temel şablonun başına verilen metni paragraf olarak ekler. */
function docxWith(text: string) {
  const zip = new PizZip(BASE_DOCX);
  const xml = zip.file('word/document.xml')!.asText();
  const body = xml.indexOf('>', xml.indexOf('<w:body')) + 1;
  zip.file('word/document.xml', `${xml.slice(0, body)}<w:p><w:r><w:t>${text}</w:t></w:r></w:p>${xml.slice(body)}`);
  return zip.generate({ type: 'nodebuffer' }) as Buffer;
}

function docxText(file: Buffer) {
  return new PizZip(file)
    .file('word/document.xml')!
    .asText()
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ');
}

function binary(res: any, cb: (err: Error | null, body: Buffer) => void) {
  const chunks: Buffer[] = [];
  res.on('data', (c: Buffer) => chunks.push(c));
  res.on('end', () => cb(null, Buffer.concat(chunks)));
}

function randomCode() {
  const letters = Array.from({ length: 3 }, () => String.fromCharCode(65 + Math.floor(Math.random() * 26))).join('');
  return `T${letters}-${String(Math.floor(Math.random() * 1000)).padStart(3, '0')}`;
}

/** Türkiye saatine göre bugünden `days` gün sonrası (YYYY-MM-DD). */
function dayFromToday(days: number) {
  const d = new Date(Date.now() + 3 * 3600_000 + days * 86_400_000);
  return d.toISOString().slice(0, 10);
}

describe('Yönetim paneli', () => {
  let app: INestApplication;
  let server: any;
  let admin: Awaited<ReturnType<typeof registerAndLogin>>;
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  beforeAll(async () => {
    app = await createApp();
    server = app.getHttpServer();
    admin = await registerAndLogin(app);
    await makePlatformAdmin(app, admin.user.id);
  });
  afterAll(() => app.close());

  it('yönetim paneli yalnızca platform yöneticilerine açık; müşteriler kuruluş açamaz', async () => {
    const user = await registerAndLogin(app);
    await request(server).get('/api/v1/admin/organizations').set(auth(user.accessToken)).expect(403);
    await request(server).get('/api/v1/admin/templates').set(auth(user.accessToken)).expect(403);
    await request(server)
      .post('/api/v1/organizations')
      .set(auth(user.accessToken))
      .send({ name: 'Kendi Kuruluşum' })
      .expect(404);

    const me = await request(server).get('/api/v1/auth/me').set(auth(admin.accessToken)).expect(200);
    expect(me.body.isPlatformAdmin).toBe(true);
    const userMe = await request(server).get('/api/v1/auth/me').set(auth(user.accessToken)).expect(200);
    expect(userMe.body.isPlatformAdmin).toBe(false);
  });

  describe('kuruluş ekleme', () => {
    const person = (prefix: string, fullName: string) => ({ email: uniqueEmail(prefix), fullName });

    async function activate(email: string) {
      await request(server)
        .post('/api/v1/auth/password-reset/confirm')
        .send({ token: extractCode(lastMailTo(app, email).text), password: PASSWORD })
        .expect(204);
      return login(app, email);
    }

    async function roleIn(user: { accessToken: string }, orgId: string) {
      const me = await request(server).get('/api/v1/auth/me').set(auth(user.accessToken)).expect(200);
      return me.body.organizations.find((o: any) => o.id === orgId)?.role.key;
    }

    it('kuruluşu Sorumlu ve Yönetici hesaplarıyla açar; her birine şifre oluşturma bağlantısı gider', async () => {
      const email = uniqueEmail('sorumlu');
      const officerPhone = `053${String(Date.now()).slice(-8)}`;
      const approver = person('yonetici', 'Ali Kaya');
      const res = await request(server)
        .post('/api/v1/admin/organizations')
        .set(auth(admin.accessToken))
        .send({ ...PROFILE, email, authorizedPerson: 'Mehmet Demir', authorizedPhone: officerPhone, approver })
        .expect(201);
      const orgId = res.body.organization.id;
      expect(res.body.members).toEqual([
        expect.objectContaining({ email, role: 'kvkk_officer', newUser: true }),
        expect.objectContaining({ email: approver.email, role: 'approver', newUser: true }),
      ]);
      // Zorunlu bilgiler girildiği için kurulum tamamlanmış sayılır.
      expect(res.body.organization.setupCompletedAt).toBeTruthy();

      const mail = lastMailTo(app, email);
      expect(mail.text).toContain('Sayın Mehmet Demir');
      expect(mail.text).toContain(PROFILE.name);
      expect(mail.text).toContain('KVKK Sorumlusu');
      expect(mail.text).toMatch(/http:\/\/localhost:3000\/sifre-belirle\?kod=/);
      // Şifre e-postayla gönderilmez.
      expect(mail.text).not.toContain(PASSWORD);
      expect(lastMailTo(app, approver.email).text).toContain('Yönetici');
      // E-posta gereksiz klasörüne düşebilir: telefonu olana SMS ile haber verilir (bağlantı SMS'te yok).
      const notice = lastSmsTo(app, officerPhone).text;
      expect(notice).toContain('Sayın Mehmet Demir');
      expect(notice).toContain('Gereksiz/Spam');
      expect(notice).not.toContain('sifre-belirle');
      // E-postanın HTML sürümünde bağlantı tıklanabilir.
      expect(textToHtml(mail.text)).toMatch(/<a href="http:\/\/localhost:3000\/sifre-belirle\?kod=/);

      const officer = await activate(email);
      expect(await roleIn(officer, orgId)).toBe('kvkk_officer');
      expect(await roleIn(await activate(approver.email), orgId)).toBe('approver');

      // Platform yöneticisi kuruluşun üyesi olmaz.
      expect(await roleIn(admin, orgId)).toBeUndefined();

      const list = await request(server).get('/api/v1/admin/organizations').set(auth(admin.accessToken)).expect(200);
      expect(list.body.items.find((o: any) => o.id === orgId)).toMatchObject({ name: PROFILE.name, email, memberCount: 2 });
    });

    it('Yönetici e-postası Sorumlununkiyle aynıysa tek "Sorumlu + Yönetici" hesabı açılır', async () => {
      const email = uniqueEmail('tek');
      const res = await request(server)
        .post('/api/v1/admin/organizations')
        .set(auth(admin.accessToken))
        .send({ name: 'Küçük Firma', email, authorizedPerson: 'Ayşe Yılmaz', approver: { email: email.toUpperCase(), fullName: 'Ayşe Yılmaz' } })
        .expect(201);
      expect(res.body.members).toEqual([expect.objectContaining({ email, role: 'officer_approver' })]);
      expect(await roleIn(await activate(email), res.body.organization.id)).toBe('officer_approver');
    });

    it('e-posta, Sorumlu ve Yönetici zorunlu', async () => {
      const approver = person('yonetici', 'Ali Kaya');
      const send = (body: object) => request(server).post('/api/v1/admin/organizations').set(auth(admin.accessToken)).send({ ...PROFILE, ...body });
      await send({ authorizedPerson: 'Mehmet Demir', approver }).expect(400);
      await send({ email: uniqueEmail(), approver }).expect(400);
      await send({ email: uniqueEmail(), authorizedPerson: 'Mehmet Demir' }).expect(400);
      await send({ email: uniqueEmail(), authorizedPerson: 'Mehmet Demir', approver: { email: 'gecersiz', fullName: 'Ali Kaya' } }).expect(400);
    });

    it('e-posta kayıtlı bir kullanıcıya aitse hesabı kuruluşa bağlanır ve bilgilendirilir', async () => {
      const existing = await registerAndLogin(app);
      const res = await request(server)
        .post('/api/v1/admin/organizations')
        .set(auth(admin.accessToken))
        .send({ name: 'İkinci Kuruluş A.Ş.', email: existing.email, authorizedPerson: 'Test Kullanıcı', approver: person('yonetici', 'Ali Kaya') })
        .expect(201);
      expect(res.body.members[0]).toMatchObject({ email: existing.email, newUser: false });
      expect(res.body.organization.setupCompletedAt).toBeNull();
      const mail = lastMailTo(app, existing.email);
      expect(mail.text).toContain('İkinci Kuruluş A.Ş.');
      expect(mail.text).toContain('/giris');
      expect(await roleIn(existing, res.body.organization.id)).toBe('kvkk_officer');
    });

    it('kuruluşun kullanıcılarını yönetir; daveti yeniden gönderir ve önceki bağlantı geçersiz olur', async () => {
      const email = uniqueEmail('yetkili');
      const res = await request(server)
        .post('/api/v1/admin/organizations')
        .set(auth(admin.accessToken))
        .send({ name: 'Üçüncü Kuruluş', email, authorizedPerson: 'Zeynep Kaya', approver: { email, fullName: 'Zeynep Kaya' } })
        .expect(201);
      const base = `/api/v1/admin/organizations/${res.body.organization.id}/members`;
      const first = extractCode(lastMailTo(app, email).text);
      await request(server)
        .post(`/api/v1/admin/organizations/${res.body.organization.id}/resend-invite`)
        .set(auth(admin.accessToken))
        .expect(200);
      const second = extractCode(lastMailTo(app, email).text);
      expect(second).not.toBe(first);
      await request(server).post('/api/v1/auth/password-reset/confirm').send({ token: first, password: PASSWORD }).expect(400);

      // E-posta sunucusu şifreyi reddederse Türkçe neden döner ve son bağlantı geçerli kalır.
      const smtp = jest
        .spyOn(app.get(MailerService), 'send')
        .mockRejectedValueOnce(new MailDeliveryError(mailFailureReason({ code: 'EAUTH' }), new Error('535 Authentication failed')));
      const failed = await request(server)
        .post(`/api/v1/admin/organizations/${res.body.organization.id}/resend-invite`)
        .set(auth(admin.accessToken))
        .expect(503);
      expect(failed.body.message).toContain('kullanıcı adını veya şifreyi kabul etmedi');
      expect(failed.body.message).toContain('önceki bağlantı geçerliliğini koruyor');
      smtp.mockRestore();
      await request(server).post('/api/v1/auth/password-reset/info').send({ token: second }).expect(200);

      // Ayrı bir Yönetici sonradan eklenir; kullanıcı bazında bağlantı yeniden gönderilir.
      const viewer = person('yonetici', 'Can Er');
      await request(server).post(base).set(auth(admin.accessToken)).send({ ...viewer, roleKey: 'viewer' }).expect(400);
      const added = await request(server).post(base).set(auth(admin.accessToken)).send({ ...viewer, roleKey: 'approver' }).expect(201);
      const firstViewer = extractCode(lastMailTo(app, viewer.email).text);
      await request(server).post(`${base}/${added.body.membership.id}/resend-invite`).set(auth(admin.accessToken)).expect(200);
      await request(server).post('/api/v1/auth/password-reset/confirm').send({ token: firstViewer, password: PASSWORD }).expect(400);

      const list = await request(server).get(base).set(auth(admin.accessToken)).expect(200);
      expect(list.body.items.map((m: any) => m.role.key).sort()).toEqual(['approver', 'officer_approver']);
      const own = list.body.items.find((m: any) => m.role.key === 'officer_approver');
      // Tek Sorumlu düşürülemez veya silinemez.
      await request(server).patch(`${base}/${own.id}`).set(auth(admin.accessToken)).send({ roleKey: 'approver' }).expect(400);
      await request(server).delete(`${base}/${own.id}`).set(auth(admin.accessToken)).expect(400);
      await request(server).patch(`${base}/${added.body.membership.id}`).set(auth(admin.accessToken)).send({ status: 'disabled' }).expect(200);
      await request(server).delete(`${base}/${added.body.membership.id}`).set(auth(admin.accessToken)).expect(204);

      // Müşteri bu uçlara erişemez.
      const outsider = await registerAndLogin(app);
      await request(server).get(base).set(auth(outsider.accessToken)).expect(403);
    });
  });

  it('kuruluşun bütün verisi tek ZIP dosyasında dışa aktarılır', async () => {
    const owner = await registerAndLogin(app);
    const orgId = await createOrg(app, owner, { ...PROFILE, name: 'Aktarım A.Ş.' });
    const phone = `0555${String(Math.floor(Math.random() * 1e7)).padStart(7, '0')}`;
    await request(server)
      .post(`/api/v1/admin/organizations/${orgId}/employees`)
      .set(auth(admin.accessToken))
      .send({ firstName: '=Ayşe', lastName: 'Yılmaz', phone })
      .expect(201);
    await request(server).get(`/api/v1/admin/organizations/${orgId}/export`).set(auth(owner.accessToken)).expect(403);

    const res = await request(server)
      .get(`/api/v1/admin/organizations/${orgId}/export`)
      .set(auth(admin.accessToken))
      .buffer()
      .parse(binary)
      .expect(200);
    expect(res.headers['content-type']).toContain('application/zip');
    const zip = new PizZip(res.body as Buffer);
    expect(zip.file('BENIOKU.txt')).toBeTruthy();
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(zip.file('veriler.xlsx')!.asNodeBuffer() as any);
    const employeesSheet = workbook.getWorksheet('employees')!;
    const header = (employeesSheet.getRow(1).values as string[]).filter(Boolean);
    expect(header).toContain('phone');
    expect(header).not.toContain('nationalId');
    const row = employeesSheet.getRow(2);
    expect(row.getCell(header.indexOf('phone') + 1).value).toBe(phone);
    // Formül gibi başlayan metin düz metin olarak yazılır.
    expect(row.getCell(header.indexOf('firstName') + 1).value).toBe("'=Ayşe");
    const usersHeader = (workbook.getWorksheet('users')!.getRow(1).values as string[]).filter(Boolean);
    expect(usersHeader).not.toContain('passwordHash');
    expect(workbook.getWorksheet('users')!.rowCount).toBe(2);
    expect(workbook.worksheets.map((w) => w.name)).toEqual(expect.arrayContaining(['documents', 'inventory_entries', 'audit_logs']));
  });

  it('aboneliği biten kuruluş bütün verisi ve yalnız ona üye kullanıcılarıyla silinir', async () => {
    const owner = await registerAndLogin(app);
    const orgId = await createOrg(app, owner, { ...PROFILE, name: 'Silinecek Ltd. Şti.' });
    const shared = await addMember(app, orgId, 'approver');
    const otherOwner = await registerAndLogin(app);
    const otherOrg = await createOrg(app, otherOwner, { ...PROFILE, name: 'Kalan A.Ş.' });
    await app.get(MembersService).add(otherOrg, null, { email: shared.email, fullName: 'Mehmet Demir', roleKey: 'approver' });
    const db = app.get<Database>(DB);
    const phone = `0555${String(Math.floor(Math.random() * 1e7)).padStart(7, '0')}`;
    await request(server)
      .post(`/api/v1/admin/organizations/${orgId}/employees`)
      .set(auth(admin.accessToken))
      .send({ firstName: 'Ayşe', lastName: 'Yılmaz', phone })
      .expect(201);
    await db.insert(portalLoginCodes).values({ phone, phoneHash: phoneHash(phone), codeHash: 'x', expiresAt: new Date(Date.now() + 60_000) });
    await db.insert(auditLogs).values({ organizationId: orgId, userId: owner.user.id, action: 'test.action' });
    const url = `/api/v1/admin/organizations/${orgId}`;

    const active = await request(server).delete(url).set(auth(admin.accessToken)).send({ confirmName: 'Silinecek Ltd. Şti.' }).expect(400);
    expect(active.body.message).toContain('Lisansı devam eden');
    await request(server)
      .patch(`${url}/license`)
      .set(auth(admin.accessToken))
      .send({ status: 'expired', expiresAt: null })
      .expect(200);
    await request(server).delete(url).set(auth(owner.accessToken)).send({ confirmName: 'Silinecek Ltd. Şti.' }).expect(403);
    await request(server).delete(url).set(auth(admin.accessToken)).send({ confirmName: 'Silinecek' }).expect(400);

    const res = await request(server).delete(url).set(auth(admin.accessToken)).send({ confirmName: 'Silinecek Ltd. Şti.' }).expect(200);
    expect(res.body).toEqual({ name: 'Silinecek Ltd. Şti.', deletedUsers: 1 });

    expect(await db.select().from(organizations).where(eq(organizations.id, orgId))).toHaveLength(0);
    expect(await db.select().from(employees).where(eq(employees.organizationId, orgId))).toHaveLength(0);
    expect(await db.select().from(portalLoginCodes).where(eq(portalLoginCodes.phoneHash, phoneHash(phone)))).toHaveLength(0);
    expect(await db.select().from(auditLogs).where(eq(auditLogs.organizationId, orgId))).toHaveLength(0);
    expect(await db.select().from(auditLogs).where(eq(auditLogs.userId, owner.user.id))).toHaveLength(0);
    // Yalnız bu kuruluşa üye olan kullanıcı silinir; başka kuruluşta da olan kalır.
    expect(await db.select().from(users).where(eq(users.id, owner.user.id))).toHaveLength(0);
    expect(await db.select().from(users).where(eq(users.id, shared.user.id))).toHaveLength(1);
    const [log] = await db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.action, 'admin.organization_deleted'), eq(auditLogs.entityId, orgId)));
    expect(log.metadata).toMatchObject({ name: 'Silinecek Ltd. Şti.', deletedUsers: 1 });
    await request(server).delete(url).set(auth(admin.accessToken)).send({ confirmName: 'Silinecek Ltd. Şti.' }).expect(404);
  });

  describe('ana doküman şablonları', () => {
    it('katalogdaki tüm şablonlar ilk sürüm olarak yayında ve yalnızca tanınan alanları içeriyor', async () => {
      const res = await request(server).get('/api/v1/admin/templates').set(auth(admin.accessToken)).expect(200);
      for (const t of DOCUMENT_TEMPLATES) {
        const item = res.body.items.find((i: any) => i.code === t.code);
        expect(item).toMatchObject({ title: t.title, currentVersion: expect.objectContaining({ versionNo: 1 }) });
      }
      const allowed = [...Object.keys(ORGANIZATION_PLACEHOLDERS), ...UNSUPPORTED_PLACEHOLDERS];
      for (const t of DOCUMENT_TEMPLATES) {
        const tags = templateTags(readFileSync(path.join(CONTENT_DIR, t.file)));
        expect({ code: t.code, unknown: tags.filter((x) => !allowed.includes(x)) }).toEqual({ code: t.code, unknown: [] });
      }
    });

    it('hatalı dosyaları reddeder', async () => {
      const code = randomCode();
      const create = (file: Buffer) =>
        request(server)
          .post('/api/v1/admin/templates')
          .set(auth(admin.accessToken))
          .field('code', code)
          .field('title', 'Deneme')
          .field('category', 'form')
          .attach('file', file, 'deneme.docx');
      const notDocx = await create(Buffer.from('düz metin')).expect(400);
      expect(notDocx.body.message).toContain('Word');
      const unknown = await create(docxWith('{{kurum.bilinmeyen}}')).expect(400);
      expect(unknown.body.message).toContain('{{kurum.bilinmeyen}}');
      const broken = await create(docxWith('{{kurum.unvan')).expect(400);
      expect(broken.body.message).toContain('{{');
    });

    it('yayınlanan sürüm yayın tarihinden itibaren yeni dokümanlara gelir; eski dokümanlar kendiliğinden değişmez', async () => {
      const code = randomCode();
      const tpl = (p = '') => `/api/v1/admin/templates/${code}${p}`;

      // Yeni şablon taslak olarak eklenir; yayınlanana kadar müşterilere görünmez.
      const created = await request(server)
        .post('/api/v1/admin/templates')
        .set(auth(admin.accessToken))
        .field('code', code.toLowerCase())
        .field('title', 'Deneme Formu')
        .field('category', 'form')
        .field('optional', 'true')
        .attach('file', docxWith('BIRINCI SURUM {{kurum.unvan}}'), 'Deneme Formu.docx')
        .expect(201);
      expect(created.body).toMatchObject({ code, optional: true, versions: [{ versionNo: 1, state: 'draft' }] });

      const owner = await registerAndLogin(app);
      const orgId = await createOrg(app, owner, { ...PROFILE, email: 'info@musteri.com.tr', authorizedPerson: 'Ali Veli' });
      const as = { ...auth(owner.accessToken), 'X-Organization-Id': orgId };
      const catalog = async () =>
        (await request(server).get('/api/v1/document-templates').set(as).expect(200)).body.items.find(
          (t: any) => t.code === code,
        );
      expect(await catalog()).toBeUndefined();

      // v1 hemen yayınlanır, müşteri dokümanı oluşturur.
      await request(server)
        .post(tpl(`/versions/${created.body.versions[0].id}/publish`))
        .set(auth(admin.accessToken))
        .send({})
        .expect(200);
      expect(await catalog()).toMatchObject({ versionNo: 1, optional: true, documentId: null });
      const doc = await request(server).post('/api/v1/documents').set(as).send({ templateCode: code }).expect(201);

      // v2 taslak yüklenir: müşteride değişiklik yok.
      const v2 = await request(server)
        .post(tpl('/versions'))
        .set(auth(admin.accessToken))
        .field('note', 'Yeni mevzuat')
        .attach('file', docxWith('IKINCI SURUM {{kurum.unvan}}'), 'Deneme Formu v2.docx')
        .expect(201);
      expect(v2.body).toMatchObject({ versionNo: 2, status: 'draft', note: 'Yeni mevzuat' });
      const docState = async () => (await request(server).get(`/api/v1/documents/${doc.body.id}`).set(as).expect(200)).body;
      expect((await docState()).templateUpdate).toBeNull();

      // Geçmiş tarihle yayınlanamaz; ileri tarihle planlanır ve o güne kadar geçerli olmaz.
      await request(server)
        .post(tpl(`/versions/${v2.body.id}/publish`))
        .set(auth(admin.accessToken))
        .send({ effectiveDate: dayFromToday(-1) })
        .expect(400);
      const scheduled = await request(server)
        .post(tpl(`/versions/${v2.body.id}/publish`))
        .set(auth(admin.accessToken))
        .send({ effectiveDate: dayFromToday(10) })
        .expect(200);
      expect(scheduled.body.versions.map((v: any) => [v.versionNo, v.state])).toEqual([
        [2, 'scheduled'],
        [1, 'current'],
      ]);
      expect((await docState()).templateUpdate).toBeNull();
      expect(await catalog()).toMatchObject({ versionNo: 1 });

      // Planlanmış yayın iptal edilip hemen yayınlanır.
      await request(server).post(tpl(`/versions/${v2.body.id}/unpublish`)).set(auth(admin.accessToken)).expect(200);
      const published = await request(server)
        .post(tpl(`/versions/${v2.body.id}/publish`))
        .set(auth(admin.accessToken))
        .send({ effectiveDate: dayFromToday(0) })
        .expect(200);
      expect(published.body.versions.map((v: any) => [v.versionNo, v.state])).toEqual([
        [2, 'current'],
        [1, 'past'],
      ]);
      // Yayındaki sürüm iptal edilemez.
      await request(server).post(tpl(`/versions/${v2.body.id}/unpublish`)).set(auth(admin.accessToken)).expect(409);

      // Mevcut doküman değişmedi, "güncelleme mevcut" görünür.
      const before = await docState();
      expect(before.versions).toHaveLength(1);
      expect(before.templateUpdate).toMatchObject({ versionNo: 2 });
      const list = await request(server).get('/api/v1/documents').set(as).expect(200);
      expect(list.body.items.find((d: any) => d.id === doc.body.id).templateUpdate).toMatchObject({ versionNo: 2 });

      // Kullanıcı güncelleyince yeni taslak v2'den üretilir.
      const regenerated = await request(server)
        .post(`/api/v1/documents/${doc.body.id}/regenerate`)
        .set(as)
        .send({})
        .expect(201);
      const file = await request(server)
        .get(`/api/v1/documents/${doc.body.id}/versions/${regenerated.body.id}/file`)
        .set(as)
        .buffer(true)
        .parse(binary)
        .expect(200);
      expect(docxText(file.body)).toContain(`IKINCI SURUM ${PROFILE.name}`);
      expect((await docState()).templateUpdate).toBeNull();

      // Elle yüklenen sürüm de v2'ye dayanır sayılır.
      await request(server)
        .post(`/api/v1/documents/${doc.body.id}/versions`)
        .set(as)
        .attach('file', docxWith('ELLE DUZENLENDI'), 'duzenli.docx')
        .expect(201);
      expect((await docState()).templateUpdate).toBeNull();

      // Yayından sonra oluşturulan dokümanlar doğrudan yeni sürümden gelir.
      const other = await registerAndLogin(app);
      const otherOrg = await createOrg(app, other, { ...PROFILE, name: 'Diğer A.Ş.', email: 'a@b.com', authorizedPerson: 'X Y' });
      const otherAs = { ...auth(other.accessToken), 'X-Organization-Id': otherOrg };
      const otherDoc = await request(server).post('/api/v1/documents').set(otherAs).send({ templateCode: code }).expect(201);
      expect(otherDoc.body.templateUpdate).toBeNull();
      const otherFile = await request(server)
        .get(`/api/v1/documents/${otherDoc.body.id}/versions/${otherDoc.body.versions[0].id}/file`)
        .set(otherAs)
        .buffer(true)
        .parse(binary)
        .expect(200);
      expect(docxText(otherFile.body)).toContain('IKINCI SURUM Diğer A.Ş.');
    });

    it('taslak sürüm silinebilir, başlık ve opsiyonellik değiştirilebilir, dosya indirilebilir', async () => {
      const code = randomCode();
      const created = await request(server)
        .post('/api/v1/admin/templates')
        .set(auth(admin.accessToken))
        .field('code', code)
        .field('title', 'Eski Başlık')
        .field('category', 'policy')
        .attach('file', docxWith('ILK'), 'Şablon.docx')
        .expect(201);
      const versionId = created.body.versions[0].id;
      expect(created.body.versions[0].fileName).toBe('Şablon.docx');

      const file = await request(server)
        .get(`/api/v1/admin/templates/${code}/versions/${versionId}/file`)
        .set(auth(admin.accessToken))
        .buffer(true)
        .parse(binary)
        .expect(200);
      expect(docxText(file.body)).toContain('ILK');

      const updated = await request(server)
        .patch(`/api/v1/admin/templates/${code}`)
        .set(auth(admin.accessToken))
        .send({ title: 'Yeni Başlık', optional: true })
        .expect(200);
      expect(updated.body).toMatchObject({ title: 'Yeni Başlık', optional: true });

      await request(server)
        .delete(`/api/v1/admin/templates/${code}/versions/${versionId}`)
        .set(auth(admin.accessToken))
        .expect(204);
      const after = await request(server).get(`/api/v1/admin/templates/${code}`).set(auth(admin.accessToken)).expect(200);
      expect(after.body.versions).toEqual([]);
    });

    it('content/ klasöründe değişen şablonu, son sürüm eski dosyaysa yeni sürüm olarak yayınlar', async () => {
      const templates = app.get(TemplatesService);
      const versionsOf = async (code: string) =>
        (await request(server).get(`/api/v1/admin/templates/${code}`).set(auth(admin.accessToken)).expect(200)).body
          .versions;

      // Gerçek liste: yeni kurulumda FRM-020'nin ilk sürümü zaten yeni dosya, bir şey eklenmez.
      await templates.applyContentUpdates();
      expect((await versionsOf('FRM-020')).map((v: any) => v.versionNo)).toEqual([1]);

      const t = DOCUMENT_TEMPLATES.find((x) => x.code === 'AYM-050')!;
      const oldSha = createHash('sha256').update(readFileSync(path.join(CONTENT_DIR, t.file))).digest('hex');
      const dir = mkdtempSync(path.join(tmpdir(), 'kvkk-content-'));
      mkdirSync(path.join(dir, path.dirname(t.file)), { recursive: true });
      writeFileSync(path.join(dir, t.file), docxWith('Yeni sürüm metni'));
      const update = { code: 'AYM-050', previousSha256: oldSha, note: 'Deneme güncellemesi' };

      // Son sürüm beklenen eski dosya değilse (yönetici başka sürüm yüklemiş) dokunulmaz.
      await templates.applyContentUpdates([{ ...update, previousSha256: 'baska' }], dir);
      expect(await versionsOf('AYM-050')).toHaveLength(1);

      await templates.applyContentUpdates([update], dir);
      const versions = await versionsOf('AYM-050');
      expect(versions.map((v: any) => [v.versionNo, v.state, v.note])).toEqual([
        [2, 'current', 'Deneme güncellemesi'],
        [1, 'past', 'İlk sürüm'],
      ]);

      // Tekrar çalışınca (her açılışta) yeni sürüm eklenmez.
      await templates.applyContentUpdates([update], dir);
      expect(await versionsOf('AYM-050')).toHaveLength(2);
    });
  });
});

describe('İlk platform yöneticisi (PLATFORM_ADMIN_EMAILS)', () => {
  it('kayıtlı kullanıcıyı yönetici yapar, kayıtlı değilse hesap açıp şifre oluşturma bağlantısı gönderir', async () => {
    const first = await createApp();
    const existing = await registerAndLogin(first);
    await first.close();

    const newEmail = uniqueEmail('yonetici');
    process.env.PLATFORM_ADMIN_EMAILS = `${existing.email.toUpperCase()}, ${newEmail}`;
    const app = await createApp();
    try {
      const server = app.getHttpServer();
      const me = await request(server).get('/api/v1/auth/me').set('Authorization', `Bearer ${existing.accessToken}`);
      expect(me.body.isPlatformAdmin).toBe(true);

      const mail = lastMailTo(app, newEmail);
      expect(mail.text).toContain('platform yöneticisi');
      await request(server)
        .post('/api/v1/auth/password-reset/confirm')
        .send({ token: extractCode(mail.text), password: PASSWORD })
        .expect(204);
      const created = await login(app, newEmail);
      await request(server)
        .get('/api/v1/admin/organizations')
        .set('Authorization', `Bearer ${created.accessToken}`)
        .expect(200);
    } finally {
      delete process.env.PLATFORM_ADMIN_EMAILS;
      await app.close();
    }
  });
});
