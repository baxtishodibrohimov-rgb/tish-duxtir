-- Skaner (og'iz skaneri, ZIP) va 3D rentgen (Telegram guruhidan) fayllarini bemorga biriktirish.
-- Fayl o'zi Telegram kanalda saqlanadi; bu yerda — ro'yxat, kim biriktirilgani va kanaldagi xabar havolasi.
alter table capture_scans add column if not exists kind text not null default 'scan';            -- scan | cbct
alter table capture_scans add column if not exists patient_id uuid references patients(id) on delete set null;   -- biriktirilgan bemor
alter table capture_scans add column if not exists suggest_id uuid references patients(id) on delete set null;   -- ism bo'yicha taklif
alter table capture_scans add column if not exists assigned_at timestamptz;
alter table capture_scans add column if not exists assigned_by uuid;
alter table capture_scans add column if not exists hint text;          -- 3D: guruhdagi izoh / ism-telefon yozilgan xabar
alter table capture_scans add column if not exists sender text;        -- 3D: kim tashlagan
alter table capture_scans add column if not exists src_chat text;      -- 3D: fayl turgan chat (guruh yoki botning shaxsiy chati)
alter table capture_scans add column if not exists src_msg bigint;
alter table capture_scans add column if not exists file_uid text;      -- Telegram file_unique_id: bir fayl ikki marta kirmasin
create unique index if not exists capture_scans_fuid on capture_scans (org_id, file_uid) where file_uid is not null;
create index if not exists capture_scans_patient on capture_scans (patient_id) where patient_id is not null;
create index if not exists capture_scans_new on capture_scans (org_id, kind) where patient_id is null and not old;

alter table orgs add column if not exists cbct_chat_id text;     -- 3D rentgenlar tashlanadigan Telegram guruh
alter table orgs add column if not exists cbct_link_code text;

-- «Eksport qilinmagan» eslatmasi: kanaldagi xabar (ro'yxatdagi Telegram tugmasi uchun).
alter table capture_scan_notes add column if not exists msg_chat text;
alter table capture_scan_notes add column if not exists msg_id bigint;
