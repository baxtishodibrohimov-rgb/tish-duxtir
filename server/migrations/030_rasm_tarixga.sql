-- 1) Agent rasmlari davolash tarixida ko'rinsin: har biriktirishda (va har sessiyada) bitta yozuv
--    «Rentgen» / «Foto» / «Rentgen va foto», sanasi — rasm olingan vaqt.
alter table treatment_records add column if not exists from_capture boolean not null default false;
alter table capture_sessions add column if not exists record_id uuid references treatment_records(id) on delete set null;

-- Oldin biriktirilgan (yozuvsiz) agent rasmlari: bemor va kun bo'yicha bitta yozuvga yig'iladi.
with g as (
  select f.org_id, f.patient_id,
         (coalesce(f.taken_at, f.created_at) at time zone 'Asia/Tashkent')::date d,
         min(coalesce(f.taken_at, f.created_at)) at,
         (array_agg(f.created_by order by f.created_at) filter (where f.created_by is not null))[1] doc,
         (array_agg(a.branch_id) filter (where a.branch_id is not null))[1] br,
         bool_or(f.kind = 'xray') x, bool_or(f.kind <> 'xray') p
    from record_files f left join capture_agents a on a.id = f.agent_id
   where f.sha256 is not null and f.record_id is null and f.comment_id is null
   group by 1, 2, 3
), ins as (
  insert into treatment_records (org_id, branch_id, patient_id, doctor_id, title, created_at, from_capture)
  select org_id, br, patient_id, doc, case when x and p then 'Rentgen va foto' when x then 'Rentgen' else 'Foto' end, at, true from g
  returning id, org_id, patient_id, created_at
)
update record_files f set record_id = ins.id
  from ins
 where f.sha256 is not null and f.record_id is null and f.comment_id is null
   and f.org_id = ins.org_id and f.patient_id = ins.patient_id
   and (coalesce(f.taken_at, f.created_at) at time zone 'Asia/Tashkent')::date = (ins.created_at at time zone 'Asia/Tashkent')::date;

-- 2) Skaner fayllari (ZIP): agent yuboradi, bot kanalga va tanlangan xodimlarga jo'natadi.
alter table orgs add column if not exists scan_chat_id bigint;
alter table orgs add column if not exists scan_link_code text;
alter table orgs add column if not exists scan_staff uuid[] not null default '{}';   -- counterparties.id (Telegram ulangan)

create table if not exists capture_scans (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references orgs(id) on delete cascade,
  agent_id    uuid references capture_agents(id) on delete set null,
  name        text not null,
  size_bytes  bigint not null,
  sent_to     int not null default 0,
  error       text,
  created_at  timestamptz not null default now()
);
create index if not exists capture_scans_org on capture_scans (org_id, created_at desc);
