import { Pool } from 'pg';
import { decryptField } from '../src/common/field-crypto';
import { encryptPhones } from '../src/db/migrate';
import { phoneHash } from '../src/training/phone';

/** 0033 öncesi düz metin telefonların açılışta şifrelenmesi (encryptPhones). */
describe('telefon şifreleme geçişi', () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  afterAll(() => pool.end());

  it('düz metin telefonları şifreler, çalışanda özeti doldurur, ikinci çalışmada değiştirmez', async () => {
    const phone = `0533${String(Math.floor(Math.random() * 1e7)).padStart(7, '0')}`;
    const org = await pool.query<{ id: string }>(`insert into organizations (name) values ('Eski Kayıt A.Ş.') returning id`);
    const user = await pool.query<{ id: string }>(
      `insert into users (email, full_name, password_hash, phone) values ($1, 'Eski Kullanıcı', 'x', $2) returning id`,
      [`eski-${phone}@test.local`, phone],
    );
    const emp = await pool.query<{ id: string }>(
      `insert into employees (organization_id, first_name, last_name, phone) values ($1, 'Eski', 'Çalışan', $2) returning id`,
      [org.rows[0].id, phone],
    );

    await encryptPhones(pool);
    const e1 = (await pool.query(`select phone, phone_hash from employees where id = $1`, [emp.rows[0].id])).rows[0];
    const u1 = (await pool.query(`select phone from users where id = $1`, [user.rows[0].id])).rows[0];
    expect(e1.phone).toMatch(/^enc:v1:/);
    expect(decryptField(e1.phone)).toBe(phone);
    expect(e1.phone_hash).toBe(phoneHash(phone));
    expect(u1.phone).toMatch(/^enc:v1:/);
    expect(decryptField(u1.phone)).toBe(phone);

    await encryptPhones(pool);
    const e2 = (await pool.query(`select phone from employees where id = $1`, [emp.rows[0].id])).rows[0];
    expect(e2.phone).toBe(e1.phone);
  });
});
