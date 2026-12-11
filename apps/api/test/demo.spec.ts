import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { SmsService } from '../src/auth/sms.service';
import { DEMO_EMAIL, DEMO_PASSWORD, loadDemo } from '../src/scripts/demo-yukle';
import { loadTrainingContent } from '../src/scripts/egitim-icerik-yukle';
import { createApp } from './helpers';

const PHONE = '05329998877';
const NOTIFY = '05305453880';
process.env.DEMO_NOTIFY_PHONE = NOTIFY;

const smsTo = (app: INestApplication, to: string) => [...app.get(SmsService).outbox].reverse().find((m) => m.to === to);

describe('DEMO hesabı (salt okunur) ve demo verisi', () => {
  let app: INestApplication;
  let token: string;
  let orgId: string;
  const lines: string[] = [];

  beforeAll(async () => {
    app = await createApp();
    // Başka bir test eğitimi zaten yüklediyse o kullanılır.
    await loadTrainingContent(process.env.DATABASE_URL!, { log: () => undefined }).catch((e: Error) => {
      if (!/zaten alt konu/.test(e.message)) throw e;
    });
    await loadDemo(process.env.DATABASE_URL!, { log: (l) => lines.push(l) });

    const server = app.getHttpServer();
    // Şifre doğruysa önce ziyaretçinin cep telefonu istenir.
    const first = await request(server).post('/api/v1/auth/login').send({ email: DEMO_EMAIL, password: DEMO_PASSWORD }).expect(200);
    expect(first.body).toMatchObject({ phoneRequired: true });
    expect(first.body.challengeId).toBeUndefined();

    const login = await request(server)
      .post('/api/v1/auth/login')
      .send({ email: DEMO_EMAIL, password: DEMO_PASSWORD, phone: '0532 999 88 77' })
      .expect(200);
    expect(login.body.channel).toBe('sms');
    const code = /(\d{6})/.exec(smsTo(app, PHONE)!.text)![1];
    expect(smsTo(app, NOTIFY)).toBeUndefined();
    const verify = await request(server).post('/api/v1/auth/verify').send({ challengeId: login.body.challengeId, code }).expect(200);
    token = verify.body.accessToken;
  });

  afterAll(async () => {
    await app.close();
  });

  const get = (path: string) =>
    request(app.getHttpServer()).get(`/api/v1${path}`).set('Authorization', `Bearer ${token}`).set('X-Organization-Id', orgId);

  it('şifre DEMO ve SMS koduyla girer; me salt okunur ve demo kuruluşu döner', async () => {
    const me = await request(app.getHttpServer()).get('/api/v1/auth/me').set('Authorization', `Bearer ${token}`).expect(200);
    expect(me.body.readOnly).toBe(true);
    expect(me.body.organizations).toHaveLength(1);
    orgId = me.body.organizations[0].id;
    expect(me.body.organizations[0].role.key).toBe('officer_approver');
  });

  it('demo verisi: taslak dokümanlar, envanter, çalışanlar, eğitim, sözleşmeler, imha planları, başvuru', async () => {
    const docs = (await get('/documents').expect(200)).body.items as { publishedVersionId: string | null }[];
    expect(docs.length).toBeGreaterThan(10);
    expect(docs.every((d) => !d.publishedVersionId)).toBe(true);

    expect((await get('/inventory').expect(200)).body.items.length).toBe(6);

    const report = (await get('/employees/training-report?year=2026').expect(200)).body.items as { fullName: string; status: string }[];
    expect(report.map((r) => [r.fullName, r.status]).sort()).toEqual([
      ['Ayşe Yılmaz', 'completed'],
      ['Mehmet Demir', 'completed'],
      ['Zeynep Kaya', 'not_completed'],
    ]);

    const contracts = (await get('/contracts').expect(200)).body.items as { type: string }[];
    expect(contracts).toHaveLength(5);

    const plans = (await get('/destruction/plans').expect(200)).body.items as { title: string; status: string }[];
    expect(plans.map((p) => p.title).sort()).toEqual([
      '2026 Aralık dönemi periyodik imha planı',
      '2027 Aralık dönemi periyodik imha planı',
      '2027 Haziran dönemi periyodik imha planı',
    ]);
    expect(plans.every((p) => p.status === 'approved')).toBe(true);

    const requests = (await get('/data-subject-requests').expect(200)).body.items as { status: string }[];
    expect(requests).toHaveLength(1);
    expect(requests[0].status).toBe('answered');
  });

  it('girişte Erdal\'a ziyaretçinin numarasıyla bildirim SMS\'i gider', async () => {
    await new Promise((r) => setTimeout(r, 100));
    expect(smsTo(app, NOTIFY)!.text).toBe(`KVKUYUM - Yeni bir demo kullanıcısı ${PHONE} cep telefonuyla giriş yaptı`);
  });

  it('iki ziyaretçi aynı anda girebilir; yanlış şifre hesabı kilitlemez; numara başına sınır var', async () => {
    const server = app.getHttpServer();
    const send = (phone: string, password = DEMO_PASSWORD) =>
      request(server).post('/api/v1/auth/login').send({ email: DEMO_EMAIL, password, phone });
    for (let i = 0; i < 6; i++) await send('05321112233', 'yanlis').expect(401);
    const a = await send('05321112233').expect(200);
    const codeA = /(\d{6})/.exec(smsTo(app, '05321112233')!.text)![1];
    const b = await send('05324445566').expect(200);
    // B'nin kodu A'nın kodunu geçersiz kılmaz.
    await request(server).post('/api/v1/auth/verify').send({ challengeId: a.body.challengeId, code: codeA }).expect(200);
    expect(b.body.challengeId).toBeDefined();

    await send('05324445566').expect(200);
    await send('05324445566').expect(200);
    await send('05324445566').expect(429);
    await send('12345').expect(400);
  });

  it('hiçbir değişiklik yapamaz', async () => {
    const server = app.getHttpServer();
    const auth = { Authorization: `Bearer ${token}`, 'X-Organization-Id': orgId };
    const res = await request(server).post('/api/v1/contracts').set(auth).send({ partyName: 'X', type: 'employment' }).expect(403);
    expect(res.body.message).toMatch(/DEMO/);
    await request(server).patch('/api/v1/organizations/current').set(auth).send({ name: 'Y' }).expect(403);
    await request(server).post('/api/v1/documents/setup').set(auth).expect(403);
    await request(server)
      .post('/api/v1/auth/change-password')
      .set('Authorization', `Bearer ${token}`)
      .send({ currentPassword: DEMO_PASSWORD, newPassword: 'YeniSifre12345' })
      .expect(403);
  });

  it('şifre sıfırlama kodu gönderilmez', async () => {
    const before = app.get(SmsService).outbox.length;
    await request(app.getHttpServer()).post('/api/v1/auth/password-reset/request').send({ email: DEMO_EMAIL });
    await new Promise((r) => setTimeout(r, 300));
    expect(app.get(SmsService).outbox.length).toBe(before);
  });

  it('yeniden yükleme --yeniden ister; --yeniden ile baştan kurulur', async () => {
    await expect(loadDemo(process.env.DATABASE_URL!, { log: () => undefined })).rejects.toThrow(/--yeniden/);
    const r = await loadDemo(process.env.DATABASE_URL!, { replace: true, log: () => undefined });
    expect(r?.organizationId).not.toBe(orgId);
    await loadDemo(process.env.DATABASE_URL!, { removeOnly: true, log: () => undefined });
  });
});
