-- =====================================================================
-- Rasm agenti: rentgen (Handy datchik) va fotoapparat (Canon) rasmlari kompyuterdagi agent orqali
-- avtomatik bemor kartasiga tushadi.
--   * "Rasm olish" sessiyasi: bemor kartasida tugma bosiladi — shu filialdagi agentlardan shu vaqt oralig'ida
--     olingan rasmlar shu bemorga yoziladi (olingan vaqt bo'yicha, kechikib kelsa ham).
--   * Sessiya "Tugatish" bilan, boshqa bemorda boshlanganda yoki 1 soat rasm kelmasa yopiladi.
--   * Bemorni aniqlab bo'lmagan rasmlar — "Kelgan rasmlar" qutisiga (capture_inbox).
-- =====================================================================
create table if not exists capture_agents (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references orgs(id) on delete cascade,
  branch_id     uuid not null references branches(id) on delete cascade,
  name          text not null,
  token_hash    text unique,                 -- sha256(token); token faqat agentda saqlanadi
  pair_code     text,                        -- ulash kodi (6 raqam), bir martalik
  pair_expires  timestamptz,
  version       text,
  last_seen_at  timestamptz,
  last_ip       text,
  created_by    uuid references users(id) on delete set null,
  created_at    timestamptz not null default now()
);
create unique index if not exists capture_agents_code on capture_agents (pair_code) where pair_code is not null;

create table if not exists capture_sessions (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references orgs(id) on delete cascade,
  branch_id    uuid not null references branches(id) on delete cascade,
  patient_id   uuid not null references patients(id) on delete cascade,
  started_by   uuid references users(id) on delete set null,
  started_at   timestamptz not null default now(),
  ended_at     timestamptz,                  -- null — davom etmoqda
  last_file_at timestamptz
);
create index if not exists capture_sessions_branch on capture_sessions (branch_id, started_at desc);

alter table record_files add column if not exists taken_at timestamptz;          -- rasm olingan vaqt (EXIF / fayl vaqti)
alter table record_files add column if not exists sha256 text;
alter table record_files add column if not exists agent_id uuid references capture_agents(id) on delete set null;
create unique index if not exists record_files_sha on record_files (org_id, sha256) where sha256 is not null;

create table if not exists capture_inbox (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references orgs(id) on delete cascade,
  branch_id    uuid not null references branches(id) on delete cascade,
  agent_id     uuid references capture_agents(id) on delete set null,
  kind         text not null check (kind in ('image', 'xray', 'file')),
  storage_path text not null,
  name         text,
  mime         text,
  size_bytes   bigint,
  taken_at     timestamptz not null,
  received_at  timestamptz not null default now(),
  sha256       text not null,
  label        text                          -- agentda yozilgan izoh (masalan internetsiz paytda bemor ismi)
);
create unique index if not exists capture_inbox_sha on capture_inbox (org_id, sha256);
create index if not exists capture_inbox_branch on capture_inbox (branch_id, taken_at);

-- Rasm olingan vaqtga mos sessiya (shu filialda). Boshlanishidan 2 daqiqa oldin olingan rasm ham hisoblanadi
-- (tugmani bosishdan oldin olingan bo'lsa). Yopilmagan sessiya: oxirgi rasm (yoki boshlanish) + 1 soatgacha.
create or replace function capture_session_for(_branch uuid, _at timestamptz)
returns uuid language sql stable as $$
  select s.id from capture_sessions s
   where s.branch_id = _branch
     and _at >= s.started_at - interval '2 minutes'
     and _at <= coalesce(s.ended_at, greatest(s.started_at, coalesce(s.last_file_at, s.started_at)) + interval '1 hour')
   order by s.started_at desc limit 1
$$;
