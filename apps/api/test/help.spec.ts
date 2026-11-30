import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createApp, registerAndLogin } from './helpers';

describe('Kullanım Kılavuzu (help/user-guide)', () => {
  let app: INestApplication;
  beforeAll(async () => {
    app = await createApp();
  });
  afterAll(async () => {
    await app.close();
  });

  it('oturum açmamış istekte 401 döner', async () => {
    await request(app.getHttpServer()).get('/api/v1/help/user-guide').expect(401);
  });

  it('oturum açmış kullanıcıya PDF gönderir', async () => {
    const { accessToken } = await registerAndLogin(app);
    const res = await request(app.getHttpServer())
      .get('/api/v1/help/user-guide')
      .set('Authorization', `Bearer ${accessToken}`)
      .buffer(true)
      .parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect(res.headers['content-type']).toContain('application/pdf');
    expect(res.headers['cache-control']).toContain('no-store');
    expect((res.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
  });
});
