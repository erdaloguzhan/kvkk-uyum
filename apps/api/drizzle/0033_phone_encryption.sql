-- Cep telefonları şifreli saklanır (Erdal, 07.12.2026): users, employees, trainers, contracts.contact_phone,
-- data_subject_requests ve portal_login_codes. Mevcut numaralar şifreleme anahtarı gerektirdiği için SQL ile değil,
-- migrate.ts'teki encryptPhones() ile şifrelenir. Çalışanda arama ve kuruluş içi tekillik phone_hash ile yapılır.
-- Bekleyen portal giriş kodları silinir (en fazla 5 dakika geçerliler; isteyen yeniden kod alır).
DELETE FROM "portal_login_codes";--> statement-breakpoint
DROP INDEX "employees_org_phone_unique";--> statement-breakpoint
DROP INDEX "employees_phone_idx";--> statement-breakpoint
DROP INDEX "portal_login_codes_phone_idx";--> statement-breakpoint
ALTER TABLE "employees" ADD COLUMN "phone_hash" text;--> statement-breakpoint
ALTER TABLE "portal_login_codes" ADD COLUMN "phone_hash" text NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "employees_org_phone_hash_unique" ON "employees" USING btree ("organization_id","phone_hash") WHERE "employees"."phone_hash" is not null;--> statement-breakpoint
CREATE INDEX "employees_phone_hash_idx" ON "employees" USING btree ("phone_hash");--> statement-breakpoint
CREATE INDEX "portal_login_codes_phone_hash_idx" ON "portal_login_codes" USING btree ("phone_hash","created_at");--> statement-breakpoint
-- İşlem kayıtlarında açık yazılmış portal telefonları maskelenir (0532 *** ** 67).
UPDATE "audit_logs" SET "metadata" = jsonb_set("metadata", '{phone}', to_jsonb(left("metadata"->>'phone', 4) || ' *** ** ' || right("metadata"->>'phone', 2)))
WHERE ("action" LIKE 'training.portal_%' OR "action" = 'user.phone_changed') AND "metadata" ? 'phone' AND ("metadata"->>'phone') ~ '^[0-9]{11}$';
