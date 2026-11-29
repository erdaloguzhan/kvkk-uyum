import { INestApplication } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import PizZip from 'pizzip';
import request from 'supertest';
import { Database, DB } from '../src/db/db.module';
import {
  addMember,
  createApp,
  createOrg,
  registerAndLogin,
  uniqueEmail,
} from './helpers';

/**
 * Test planının 2. turunda (29 Kasım 2026) eklenen ve mevcut testlerde karşılığı olmayan senaryolar.
 * Senaryo numaraları test planındaki "2. tur ek senaryoları" tablosundadır.
 */
describe('Test turu 2 senaryoları', () => {
  let app: INestApplication;
  let server: any;
  let db: Database;

  beforeAll(async () => {
    app = await createApp();
    server = app.getHttpServer();
    db = app.get<Database>(DB);
  });
  afterAll(() => app.close());

  const HOUR = 60 * 60 * 1000;

  async function org(name: string) {
    const owner = await registerAndLogin(app);
    const orgId = await createOrg(app, owner, { name, address: 'Atatürk Cad. No:1 Ankara' });
    const officer = await addMember(app, orgId, 'kvkk_officer', 'Selin Sorumlu');
    const manager = await addMember(app, orgId, 'approver', 'Zeynep Yönetici');
    const as = (u: { accessToken: string }) => ({ Authorization: `Bearer ${u.accessToken}`, 'X-Organization-Id': orgId });
    return { orgId, owner, officer, manager, as };
  }

  it('SG-05: Profilim telefonu 05XXXXXXXXX biçimine çevirir, geçersiz numarayı reddeder', async () => {
    const user = await registerAndLogin(app);
    const auth = { Authorization: `Bearer ${user.accessToken}` };
    await request(server).patch('/api/v1/auth/me/phone').set(auth).send({ phone: '+90 532 111 22 33' }).expect(200);
    const me = await request(server).get('/api/v1/auth/me').set(auth).expect(200);
    expect(me.body.user?.phone ?? me.body.phone).toBe('05321112233');
    await request(server).patch('/api/v1/auth/me/phone').set(auth).send({ phone: '12345' }).expect(400);
    await request(server).patch('/api/v1/auth/me/phone').set(auth).send({ phone: '0212 111 22 33' }).expect(400);
  });

  it('EP-01: kayıtlı olmayan telefon için portal kodu isteği aynı yanıtı alır ve ad içermez', async () => {
    const res = await request(server).post('/api/v1/training-portal/login/code').send({ phone: '05559998877' }).expect(200);
    expect(Object.keys(res.body).sort()).toEqual(['challengeId', 'destination', 'expiresInSeconds']);
    expect(JSON.stringify(res.body)).not.toMatch(/fullName|name/i);
    // Kod hiçbir yere gitmediği için tahminle giriş yapılamaz.
    await request(server).post('/api/v1/training-portal/login').send({ challengeId: res.body.challengeId, code: '000000' }).expect(401);
  });

  it('VI-01 / VI-04: taslak olay silinebilir; FRM-020 Word çıktısı cevaplarla açılır, onaylı olay silinemez', async () => {
    const { officer, manager, as } = await org('Tur İki Sağlık A.Ş.');
    const detectedAt = new Date(Date.now() - 2 * HOUR).toISOString();
    const draft = await request(server).post('/api/v1/incidents').set(as(officer)).send({ title: 'Silinecek taslak', detectedAt }).expect(201);
    await request(server).delete(`/api/v1/incidents/${draft.body.id}`).set(as(manager)).expect(403);
    await request(server).delete(`/api/v1/incidents/${draft.body.id}`).set(as(officer)).expect(204);
    await request(server).get(`/api/v1/incidents/${draft.body.id}`).set(as(officer)).expect(404);

    const created = await request(server)
      .post('/api/v1/incidents')
      .set(as(officer))
      .send({
        title: 'Kayıp dizüstü bilgisayar',
        detectedAt,
        form: {
          description: 'Satış temsilcisinin şifresiz dizüstü bilgisayarı araçtan çalındı.',
          sources: ['Kaza/ İhmal'],
          personalCategories: ['Kimlik', 'İletişim'],
          likelihood: 'high',
          estimatedPeople: 120,
        },
      })
      .expect(201);
    const id = created.body.id;
    const docx = await request(server)
      .get(`/api/v1/incidents/${id}/form.docx`)
      .set(as(officer))
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      })
      .expect(200);
    const xml = new PizZip(docx.body as Buffer).file('word/document.xml')!.asText().replace(/<[^>]+>/g, '');
    expect(xml).toContain('Satış temsilcisinin şifresiz dizüstü bilgisayarı araçtan çalındı.');
    expect(xml).toContain('Tur İki Sağlık A.Ş.');
    expect(xml).toContain('120');

    await request(server).post(`/api/v1/incidents/${id}/submit`).set(as(officer)).send({ approverId: manager.user.id }).expect(200);
    await request(server).post(`/api/v1/incidents/${id}/approve`).set(as(manager)).send({}).expect(200);
    await request(server).delete(`/api/v1/incidents/${id}`).set(as(officer)).expect(409);
    await request(server).patch(`/api/v1/incidents/${id}`).set(as(officer)).send({ title: 'değişti' }).expect(409);
  });

  it('GV-11: başka kuruluşun ihlal ve başvuru kayıtlarına erişilemez', async () => {
    const a = await org('A Kuruluşu');
    const b = await org('B Kuruluşu');
    const incident = await request(server)
      .post('/api/v1/incidents')
      .set(a.as(a.officer))
      .send({ title: 'A olayı', detectedAt: new Date().toISOString() })
      .expect(201);
    const dsr = await request(server)
      .post('/api/v1/data-subject-requests')
      .set(a.as(a.officer))
      .field({ channel: 'notary', receivedOn: new Date().toISOString().slice(0, 10), fullName: 'Ali Veli', birthDate: '1980-01-01', phone: '', email: uniqueEmail('ilgili'), address: 'Kızılay / Ankara', relationship: 'former_employee', responseMethod: 'postal', description: 'Verilerimi öğrenmek istiyorum.', items: JSON.stringify([{ no: 1 }]) });
    expect(dsr.status).toBe(201);

    for (const path of [`/api/v1/incidents/${incident.body.id}`, `/api/v1/incidents/${incident.body.id}/form.docx`]) {
      const res = await request(server).get(path).set(b.as(b.officer));
      expect([403, 404]).toContain(res.status);
    }
    const bList = await request(server).get('/api/v1/incidents').set(b.as(b.officer)).expect(200);
    expect(bList.body.items).toHaveLength(0);
    if (dsr.status === 201) {
      for (const path of [`/api/v1/data-subject-requests/${dsr.body.id}`, `/api/v1/data-subject-requests/${dsr.body.id}/pdf`]) {
        const res = await request(server).get(path).set(b.as(b.officer));
        expect([403, 404]).toContain(res.status);
      }
    }
    // B, A'nın kuruluş numarasını başlığa yazarak da erişemez.
    const spoof = await request(server)
      .get(`/api/v1/incidents/${incident.body.id}`)
      .set({ Authorization: `Bearer ${b.officer.accessToken}`, 'X-Organization-Id': a.orgId });
    expect([403, 404]).toContain(spoof.status);
  });

  it('GV-10: başvurudaki T.C. kimlik no veritabanında düz metin olarak durmaz', async () => {
    const a = await org('Şifreleme Kontrol A.Ş.');
    const settings = await request(server).get('/api/v1/data-subject-requests/form-settings').set(a.as(a.officer)).expect(200);
    await request(server)
      .post(`/api/v1/request-form/${settings.body.key}`)
      .field({
        fullName: 'Ayşe Yılmaz',
        nationalId: '10000000146',
        birthDate: '1985-04-12',
        phone: '0532 111 22 33',
        email: uniqueEmail('basvuran'),
        address: 'Atatürk Cad. No:1 Kadıköy / İstanbul',
        relationship: 'former_employee',
        responseMethod: 'email',
        description: 'Hakkımdaki verileri öğrenmek istiyorum.',
        items: JSON.stringify([{ no: 1 }]),
        consent: 'true',
      })
      .expect(201);
    const rows = await db.execute(sql`select national_id::text as v from data_subject_requests where organization_id = ${a.orgId}`);
    const stored = String((rows as any).rows?.[0]?.v ?? (rows as any)[0]?.v);
    expect(stored).toBeTruthy();
    expect(stored).not.toContain('10000000146');
    const cols = await db.execute(
      sql`select table_name from information_schema.columns where column_name like 'national_id%' and table_name in ('employees', 'trainers')`,
    );
    expect(((cols as any).rows ?? cols).length).toBe(0);
  });
});
