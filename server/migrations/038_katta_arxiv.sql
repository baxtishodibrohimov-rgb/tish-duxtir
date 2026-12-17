-- =====================================================================
-- Katta fayllar arxivi: rasm agenti kurs videolari va bemor papkalari (ZIP) ni bo'laklab yuklaydi,
-- server ularni yuborilgan tartibda (FIFO) bot orqali alohida ARXIV KANALIGA joylaydi.
--   Bitta fayl ≤ 2000 MB (o'zimizning Bot API server chegarasi); kattasini agent o'zi bo'ladi.
--   Kanalga joylangach vaqtinchalik fayl serverdan o'chiriladi.
-- =====================================================================
alter table orgs add column if not exists vault_chat_id text;
alter table orgs add column if not exists vault_link_code text;

create sequence if not exists vault_seq;

create table if not exists vault_items (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references orgs(id) on delete cascade,
  agent_id     uuid references capture_agents(id) on delete set null,
  kind         text not null check (kind in ('video', 'file', 'note')),
  sha256       text,                      -- note uchun: matn kaliti (qayta yuborilsa takrorlanmaydi)
  size_bytes   bigint not null default 0,
  received     bigint not null default 0,
  name         text,
  collection   text,
  section      text,
  idx          int,
  total        int,
  caption      text,
  path         text,                      -- vaqtinchalik fayl (files ichida)
  status       text not null default 'uploading' check (status in ('uploading', 'queued', 'posted', 'failed', 'expired')),
  seq          bigint,                    -- navbatdagi o'rni (complete / note paytida beriladi)
  message_ids  int[] not null default '{}',
  error        text,
  attempts     int not null default 0,
  next_try_at  timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  posted_at    timestamptz
);
create index if not exists vault_items_queue on vault_items (org_id, seq) where status = 'queued';
create index if not exists vault_items_sha on vault_items (org_id, sha256);
create index if not exists vault_items_list on vault_items (org_id, created_at desc);
