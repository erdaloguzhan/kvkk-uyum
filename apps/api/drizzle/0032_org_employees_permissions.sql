-- Erdal (06.12.2026): kuruluş kendi çalışanlarını Sorumlu panelindeki "Çalışanlar" menüsünden girer.
-- Sorumlu ve Sorumlu + Yönetici çalışanları görür ve yönetir; Yönetici yalnızca görür.
UPDATE "roles" SET "permissions" = "permissions" || ARRAY['employees.read','employees.manage']::text[]
WHERE "is_system" AND "key" IN ('kvkk_officer','officer_approver') AND NOT ('employees.manage' = ANY("permissions"));
--> statement-breakpoint
UPDATE "roles" SET "permissions" = "permissions" || ARRAY['employees.read']::text[]
WHERE "is_system" AND "key" = 'approver' AND NOT ('employees.read' = ANY("permissions"));
