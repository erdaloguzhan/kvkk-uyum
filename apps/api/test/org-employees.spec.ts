import { INestApplication } from '@nestjs/common';
import ExcelJS from 'exceljs';
import request from 'supertest';
import { addMember, createApp, createOrg, makePlatformAdmin, registerAndLogin, uniqueEmail } from './helpers';

let phoneSeq = 300000000 + Math.floor(Math.random() * 600000000);
const uniquePhone = () => `05${phoneSeq++}`;

/** Kuruluşun kendi çalışanları: Sorumlu panelindeki "Çalışanlar" menüsü (Erdal 06.12.2026). */
describe('Kuruluş çalışanları (Sorumlu paneli)', () => {
  let app: INestApplication;
  let server: any;

  beforeAll(async () => {
    app = await createApp();
    server = app.getHttpServer();
  });
  afterAll(() => app.close());

  async function setupOrg(name = 'Çalışan Test A.Ş.') {
    const owner = await registerAndLogin(app);
    const orgId = await createOrg(app, owner, { name });
    const as = (token: string) => ({ Authorization: `Bearer ${token}`, 'X-Organization-Id': orgId });
    return { owner, orgId, as };
  }

  it('Sorumlu çalışan ekler, düzenler, siler; kayıtlar işlem kayıtlarına yazılır', async () => {
    const { owner, orgId, as } = await setupOrg();
    const officer = await addMember(app, orgId, 'kvkk_officer');
    const phone = uniquePhone();
    const created = await request(server)
      .post('/api/v1/employees')
      .set(as(officer.accessToken))
      .send({ firstName: 'Ayşe', lastName: 'Yılmaz', phone: phone.replace(/^0/, '+90 '), email: uniqueEmail('ayse') })
      .expect(201);
    expect(created.body).toMatchObject({ organizationId: orgId, phone });

    // Aynı telefonla ikinci çalışan olmaz.
    await request(server)
      .post('/api/v1/employees')
      .set(as(officer.accessToken))
      .send({ firstName: 'Başka', lastName: 'Kişi', phone })
      .expect(409);

    await request(server)
      .patch(`/api/v1/employees/${created.body.id}`)
      .set(as(owner.accessToken))
      .send({ lastName: 'Yılmaz-Kaya', terminationDate: '2026-11-30' })
      .expect(200)
      .expect((r) => expect(r.body.lastName).toBe('Yılmaz-Kaya'));

    const list = await request(server).get('/api/v1/employees').set(as(officer.accessToken)).expect(200);
    expect(list.body.items).toHaveLength(1);
    expect(list.body.items[0]).toMatchObject({ lastName: 'Yılmaz-Kaya', trainingCount: 0 });
    expect(list.body.items[0].nationalId).toBeUndefined();

    await request(server).delete(`/api/v1/employees/${created.body.id}`).set(as(officer.accessToken)).expect(204);
    await request(server).get('/api/v1/employees').set(as(officer.accessToken)).expect(200).expect((r) => expect(r.body.items).toEqual([]));

    const audit = await request(server).get('/api/v1/audit-logs').set(as(owner.accessToken)).expect(200);
    const actions = audit.body.items.map((l: any) => l.action);
    expect(actions).toEqual(expect.arrayContaining(['training.employee_created', 'training.employee_updated', 'training.employee_deleted']));
    expect(audit.body.items.find((l: any) => l.action === 'training.employee_created').user.id).toBe(officer.user.id);
  });

  it('Sorumlu Excel ile içe aktarır (önce denetim), şablonu indirir', async () => {
    const { owner, as } = await setupOrg();
    await request(server).get('/api/v1/employees/import-template').set(as(owner.accessToken)).expect(200);

    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Çalışanlar');
    sheet.addRow(['Adı', 'Soyadı', 'İşe Giriş Tarihi', 'Cep Telefonu', 'E-posta']);
    sheet.addRow(['Elif', 'Demir', '15.03.2020', uniquePhone(), '']);
    sheet.addRow(['Can', 'Kaya', '', uniquePhone(), uniqueEmail('can')]);
    const file = Buffer.from(await workbook.xlsx.writeBuffer());

    const check = await request(server)
      .post('/api/v1/employees/import')
      .query({ dryRun: 'true' })
      .set(as(owner.accessToken))
      .attach('file', file, 'calisanlar.xlsx')
      .expect(200);
    expect(check.body).toMatchObject({ dryRun: true, created: 2, updated: 0 });
    await request(server).get('/api/v1/employees').set(as(owner.accessToken)).expect(200).expect((r) => expect(r.body.items).toEqual([]));

    await request(server).post('/api/v1/employees/import').set(as(owner.accessToken)).attach('file', file, 'calisanlar.xlsx').expect(200);
    const list = await request(server).get('/api/v1/employees').set(as(owner.accessToken)).expect(200);
    expect(list.body.items.map((e: any) => e.firstName)).toEqual(['Can', 'Elif']);
  });

  it('Yönetici yalnızca görür; başka kuruluşun çalışanına erişilemez; yönetim paneli de aynı listeyi görür', async () => {
    const a = await setupOrg('Birinci A.Ş.');
    const b = await setupOrg('İkinci A.Ş.');
    const approver = await addMember(app, a.orgId, 'approver');
    const emp = await request(server)
      .post('/api/v1/employees')
      .set(a.as(a.owner.accessToken))
      .send({ firstName: 'Zeynep', lastName: 'Ak', phone: uniquePhone() })
      .expect(201);

    await request(server).get('/api/v1/employees').set(a.as(approver.accessToken)).expect(200).expect((r) => expect(r.body.items).toHaveLength(1));
    await request(server).post('/api/v1/employees').set(a.as(approver.accessToken)).send({ firstName: 'X', lastName: 'Y' }).expect(403);
    await request(server).patch(`/api/v1/employees/${emp.body.id}`).set(a.as(approver.accessToken)).send({ lastName: 'Z' }).expect(403);
    await request(server).delete(`/api/v1/employees/${emp.body.id}`).set(a.as(approver.accessToken)).expect(403);

    // B kuruluşunun sorumlusu A'nın çalışanını göremez/değiştiremez.
    await request(server).get('/api/v1/employees').set(b.as(b.owner.accessToken)).expect(200).expect((r) => expect(r.body.items).toEqual([]));
    await request(server).patch(`/api/v1/employees/${emp.body.id}`).set(b.as(b.owner.accessToken)).send({ lastName: 'Z' }).expect(404);
    await request(server).delete(`/api/v1/employees/${emp.body.id}`).set(b.as(b.owner.accessToken)).expect(404);
    // Başka kuruluşun başlığıyla da girilemez (üye değil).
    await request(server).get('/api/v1/employees').set(b.as(a.owner.accessToken)).expect(403);

    // Kuruluş kullanıcısı yönetim paneli uçlarını kullanamaz; platform yöneticisi aynı kaydı görür.
    await request(server).get(`/api/v1/admin/organizations/${a.orgId}/employees`).set(a.as(a.owner.accessToken)).expect(403);
    const admin = await registerAndLogin(app, uniqueEmail('calisan-admin'));
    await makePlatformAdmin(app, admin.user.id);
    const adminList = await request(server)
      .get(`/api/v1/admin/organizations/${a.orgId}/employees`)
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .expect(200);
    expect(adminList.body.items.map((e: any) => e.id)).toEqual([emp.body.id]);
  });
});
