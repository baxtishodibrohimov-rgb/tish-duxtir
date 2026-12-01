-- =====================================================================
-- Rasmlar arxivi: fayllar har kecha yopiq Telegram kanalga yuboriladi; serverda kichik nusxa qoladi,
-- asl fayl yuborilgandan N kun keyin o'chiriladi va kerak bo'lganda Telegramdan olib kelinadi.
-- =====================================================================
alter table record_files add column if not exists thumb_path text;          -- kichik nusxa (doim serverda)
alter table record_files add column if not exists tg_file_id text;          -- Telegramdagi fayl
alter table record_files add column if not exists tg_message_id bigint;
alter table record_files add column if not exists tg_chat_id bigint;
alter table record_files add column if not exists archived_at timestamptz;  -- kanalga yuborilgan vaqt
alter table record_files add column if not exists local_deleted_at timestamptz; -- asl fayl serverdan o'chirilgan vaqt
alter table record_files add column if not exists archive_error text;
create index if not exists record_files_archive on record_files (org_id, created_at) where archived_at is null;

alter table orgs add column if not exists telegram_archive_chat_id bigint;
alter table orgs add column if not exists archive_link_code text;
alter table orgs add column if not exists archive_keep_days int not null default 7 check (archive_keep_days between 0 and 365);
alter table orgs add column if not exists archive_last_run date;
