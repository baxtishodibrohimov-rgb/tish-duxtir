-- =====================================================================
-- Telegram bot: kontragentni (shifokor, hamshira, texnik...) Telegram chatiga ulash.
--   Kartada "Telegramni ulash" → bir martalik havola t.me/<bot>?start=<kod> → bot chat ID ni yozadi.
-- =====================================================================
alter table counterparties add column if not exists telegram_chat_id bigint;
alter table counterparties add column if not exists telegram_name text;

create table if not exists tg_link_codes (
  code            text primary key,
  org_id          uuid not null references orgs(id) on delete cascade,
  counterparty_id uuid not null references counterparties(id) on delete cascade,
  created_by      uuid references users(id) on delete set null,
  expires_at      timestamptz not null default now() + interval '7 days'
);

-- Pul berilganda yuborilgan xabarlar (ikki marta yubormaslik va xatoni ko'rish uchun).
create table if not exists tg_outbox (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references orgs(id) on delete cascade,
  move_id    uuid unique references money_moves(id) on delete cascade,
  chat_id    bigint not null,
  status     text not null default 'pending' check (status in ('pending', 'sent', 'error')),
  error      text,
  created_at timestamptz not null default now(),
  sent_at    timestamptz
);
