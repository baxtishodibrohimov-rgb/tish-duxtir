-- =====================================================================
-- Bemor chaqirish eslatmalari (eslatish statusi bor bemorlar) — Telegram biznes akkaunt orqali xodimlarga.
--   Chaqirish sanasi = oxirgi tashrif + statusdagi oylar. Yakshanba 09:00 — keyingi hafta ro'yxati;
--   har kuni 09/12/15/18 — hali yozilmaganlar; har kuni 09:00 — ertaga keladiganlar.
-- =====================================================================
alter table orgs add column if not exists tg_owner_user_id bigint;         -- biznes akkaunt egasi (Telegram user id)
alter table orgs add column if not exists tg_biz_code text;                -- egani bog'lash kodi (/biznes <kod>)
alter table orgs add column if not exists recall_start date not null default '2026-11-30';  -- shundan oldingi sanalar hisobga olinmaydi

create table if not exists tg_business_connections (
  id            text primary key,
  owner_user_id bigint not null,
  enabled       boolean not null default true,
  can_reply     boolean not null default true,
  updated_at    timestamptz not null default now()
);

-- Biznes akkauntga yozgan xodimlar (xabar matni saqlanmaydi — faqat kim va qachon).
create table if not exists tg_chats (
  org_id      uuid not null references orgs(id) on delete cascade,
  chat_id     bigint not null,
  name        text,
  username    text,
  last_in_at  timestamptz,           -- xodim oxirgi marta yozgan vaqt (24 soatlik qoida uchun)
  recall      boolean not null default false,   -- bemor chaqirish eslatmalarini oladi
  last_error  text,
  last_sent_at timestamptz,
  primary key (org_id, chat_id)
);

-- Botni o'zi ochgan foydalanuvchilar (biznes orqali bormasa — bot orqali yuboriladi).
create table if not exists tg_bot_users (
  chat_id   bigint primary key,
  name      text,
  last_at   timestamptz not null default now()
);

create table if not exists tg_recall_sent (
  org_id  uuid not null references orgs(id) on delete cascade,
  slot    text not null,
  sent_at timestamptz not null default now(),
  primary key (org_id, slot)
);

-- Chaqirish ro'yxati: _today holatiga ko'ra hali (to'g'ri) yozilmagan bemorlar.
--   wk — chaqirish sanasi tushgan hafta dushanbasi; ro'yxatga undan oldingi yakshanba (wk - 1) kiradi.
--   Yozilgan deb hisoblanadi: oxirgi tashrifdan keyingi qabul wk + 13 (keyingi hafta yakshanbasi) gacha bo'lsa.
create or replace function recall_list(_org uuid, _today date)
returns table (patient_id uuid, branch_id uuid, full_name text, phone text, card_number text, months int,
               last_visit date, due date, wk date, next_visit timestamptz, late boolean)
language sql stable as $$
  with st as (
    select id, reminder_months m from patient_statuses where org_id = _org and kind = 'reminder' and reminder_months > 0
  ), p as (
    select pt.id, pt.home_branch_id, pt.full_name, pt.phone, pt.card_number,
           (select min(st.m) from st where st.id = any(pt.status_ids)) m
      from patients pt
     where pt.org_id = _org and pt.deleted_at is null and pt.status_ids && (select coalesce(array_agg(id), '{}') from st)
  ), lv as (
    select p.*, (select max(v.starts_at) from visits v where v.patient_id = p.id and v.starts_at < now()
                   and v.status not in ('cancelled', 'no_show', 'moved')) last_at
      from p
  ), d as (
    select lv.*, ((lv.last_at at time zone 'Asia/Tashkent')::date + make_interval(months => lv.m))::date due from lv where lv.last_at is not null
  ), w as (
    select d.*, (d.due - (extract(isodow from d.due)::int - 1))::date wk,
           (select min(v.starts_at) from visits v where v.patient_id = d.id and v.starts_at > d.last_at
              and v.status not in ('cancelled', 'no_show', 'moved')) nx
      from d
  )
  select w.id, w.home_branch_id, w.full_name, w.phone, w.card_number, w.m, (w.last_at at time zone 'Asia/Tashkent')::date, w.due, w.wk, w.nx,
         w.nx is not null
    from w join orgs o on o.id = _org
   where _today >= w.wk - 1 and w.due >= o.recall_start
     and (w.nx is null or (w.nx at time zone 'Asia/Tashkent')::date > w.wk + 13)
   order by w.due, w.full_name
$$;

-- Ertaga keladigan (eslatish statusi bor) bemorlar.
create or replace function recall_tomorrow(_org uuid, _today date)
returns table (patient_id uuid, branch_id uuid, full_name text, phone text, card_number text, starts_at timestamptz)
language sql stable as $$
  select pt.id, v.branch_id, pt.full_name, pt.phone, pt.card_number, v.starts_at
    from visits v join patients pt on pt.id = v.patient_id
   where v.org_id = _org and v.status not in ('cancelled', 'no_show', 'moved')
     and (v.starts_at at time zone 'Asia/Tashkent')::date = _today + 1
     and pt.status_ids && (select coalesce(array_agg(id), '{}') from patient_statuses where org_id = _org and kind = 'reminder')
   order by v.starts_at
$$;
