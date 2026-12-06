-- =====================================================================
-- Shifokorlarga kunlik Telegram hisobot: kassa yopilganda (yopilmasa — 23:00 da) yuboriladi.
--   Har bir shifokor, filial va kun uchun bitta yozuv — ikki marta yuborilmaydi.
-- =====================================================================
create table if not exists tg_daily_sent (
  id              uuid primary key default gen_random_uuid(),
  org_id          uuid not null references orgs(id) on delete cascade,
  branch_id       uuid not null references branches(id) on delete cascade,
  day             date not null,
  counterparty_id uuid not null references counterparties(id) on delete cascade,
  status          text not null default 'pending' check (status in ('pending', 'sent', 'error', 'empty')),
  error           text,
  created_at      timestamptz not null default now(),
  unique (branch_id, day, counterparty_id)
);
