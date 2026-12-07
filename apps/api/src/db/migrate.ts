import path from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';
import { encryptField, isEncrypted } from '../common/field-crypto';
import { phoneHash } from '../training/phone';

export async function runMigrations(databaseUrl: string) {
  const pool = new Pool({ connectionString: databaseUrl });
  try {
    await migrate(drizzle(pool), { migrationsFolder: path.resolve(__dirname, '../../drizzle') });
    await encryptPhones(pool);
  } finally {
    await pool.end();
  }
}

/** Şifreli saklanan telefon sütunları; `hash` varsa arama özeti de doldurulur (0032). */
const PHONE_COLUMNS: { table: string; column: string; hash?: string }[] = [
  { table: 'users', column: 'phone' },
  { table: 'employees', column: 'phone', hash: 'phone_hash' },
  { table: 'trainers', column: 'phone' },
  { table: 'contracts', column: 'contact_phone' },
  { table: 'data_subject_requests', column: 'phone' },
];

/**
 * 0032 öncesinde düz metin kaydedilmiş cep telefonlarını şifreler; çalışanlarda özetini doldurur.
 * Her açılışta çalışır; şifrelenecek kayıt yoksa hiçbir şey yapmaz. Hata olursa hiçbir kayıt değişmez.
 */
export async function encryptPhones(pool: Pool) {
  const client = await pool.connect();
  try {
    await client.query('begin');
    for (const { table, column, hash } of PHONE_COLUMNS) {
      const { rows } = await client.query<{ id: string; value: string }>(
        `select id, ${column} as value from ${table} where ${column} is not null and ${column} not like 'enc:v1:%' for update`,
      );
      for (const row of rows) {
        if (isEncrypted(row.value)) continue;
        if (hash) {
          await client.query(`update ${table} set ${column} = $1, ${hash} = $2 where id = $3`, [
            encryptField(row.value),
            phoneHash(row.value),
            row.id,
          ]);
        } else {
          await client.query(`update ${table} set ${column} = $1 where id = $2`, [encryptField(row.value), row.id]);
        }
      }
      if (rows.length) console.log(`${table}.${column}: ${rows.length} telefon şifrelendi`);
    }
    await client.query('commit');
  } catch (err) {
    await client.query('rollback');
    throw err;
  } finally {
    client.release();
  }
}

if (require.main === module) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL tanımlı değil');
  runMigrations(url).then(() => console.log('Migration tamamlandı'));
}
