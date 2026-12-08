-- Laboratoriya → «Skanerlar» ro'yxati: bemor nomi, skanerlangan vaqt va Telegram kanaldagi xabar (havola uchun).
alter table capture_scans add column if not exists label text;
alter table capture_scans add column if not exists taken_at timestamptz;
alter table capture_scans add column if not exists msg_chat text;      -- xabar yuborilgan kanal (havola shu kanalga)
alter table capture_scans add column if not exists msg_id bigint;
-- Eski yozuvlar: bemor nomi izohdan («👤 ...» qatori) olinadi.
update capture_scans set label = substring(caption from '👤 ([^' || chr(10) || ']+)') where label is null and caption like '%👤 %';
