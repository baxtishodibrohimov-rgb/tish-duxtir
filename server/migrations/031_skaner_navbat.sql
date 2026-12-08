-- Skaner fayllari navbati: katta fayl (2 GB gacha) avval serverga saqlanadi, keyin fonda Telegramga yuboriladi.
-- Yuborib bo'lmasa — bir necha marta qayta urinadi.
alter table capture_scans add column if not exists storage_path text;
alter table capture_scans add column if not exists caption text;
alter table capture_scans add column if not exists attempts int not null default 0;
alter table capture_scans add column if not exists sent_at timestamptz;
update capture_scans set sent_at = created_at where sent_at is null and sent_to > 0;
create index if not exists capture_scans_queue on capture_scans (created_at) where sent_at is null and storage_path is not null;
