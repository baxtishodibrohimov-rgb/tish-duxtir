-- =====================================================================
-- Eslatish statusi berilgan kun hisobga olinadi: «1 oydan keyin» bugun belgilansa — bugundan 1 oy.
--   Hisob boshi = max(oxirgi tashrif, status berilgan vaqt). Tashrifi bo'lmagan bemor ham ro'yxatga tushadi.
-- Chaqiriladigan filial: oxirgi tashrif bo'lgan filial (bo'lmasa — bemorning asosiy filiali).
-- =====================================================================
alter table patients add column if not exists reminder_since timestamptz;

create or replace function patients_reminder_since() returns trigger language plpgsql as $$
declare added boolean;
begin
  select exists (select 1 from patient_statuses s
                  where s.kind = 'reminder' and s.id = any(new.status_ids)
                    and (tg_op = 'INSERT' or not (s.id = any(coalesce(old.status_ids, '{}'))))) into added;
  if added then new.reminder_since := now(); end if;
  return new;
end $$;
drop trigger if exists patients_reminder_since on patients;
create trigger patients_reminder_since before insert or update of status_ids on patients for each row execute function patients_reminder_since();

drop function if exists recall_list(uuid, date);
create function recall_list(_org uuid, _today date)
returns table (patient_id uuid, branch_id uuid, full_name text, phone text, card_number text, months int,
               last_visit date, due date, wk date, next_visit timestamptz, late boolean)
language sql stable as $$
  with st as (
    select id, reminder_months m from patient_statuses where org_id = _org and kind = 'reminder' and reminder_months > 0
  ), lv as (
    select pt.id, pt.home_branch_id, pt.full_name, pt.phone, pt.card_number, pt.recall_on, pt.recall_set_at, pt.reminder_since,
           (select min(st.m) from st where st.id = any(pt.status_ids)) m,
           v.starts_at last_at, v.branch_id last_branch
      from patients pt
      left join lateral (select v.starts_at, v.branch_id from visits v where v.patient_id = pt.id and v.starts_at < now()
                           and v.status not in ('cancelled', 'no_show', 'moved') order by v.starts_at desc limit 1) v on true
     where pt.org_id = _org and pt.deleted_at is null
       and (pt.recall_on is not null or pt.status_ids && (select coalesce(array_agg(id), '{}') from st))
  ), d as (
    -- statusdagi «N oydan keyin»
    select lv.*, greatest(lv.last_at, lv.reminder_since) base_at from lv where lv.recall_on is null and lv.m is not null
  ), e as (
    select d.id, coalesce(d.last_branch, d.home_branch_id) br, d.full_name, d.phone, d.card_number, d.m, d.last_at,
           ((d.base_at at time zone 'Asia/Tashkent')::date + make_interval(months => d.m))::date due, d.base_at after_at
      from d where d.base_at is not null
    union all
    -- qo'lda belgilangan keyingi kelish sanasi
    select lv.id, coalesce(lv.last_branch, lv.home_branch_id), lv.full_name, lv.phone, lv.card_number, null::int, lv.last_at,
           lv.recall_on, lv.recall_set_at
      from lv where lv.recall_on is not null
  ), w as (
    select e.*, (e.due - (extract(isodow from e.due)::int - 1))::date wk,
           (select min(v.starts_at) from visits v where v.patient_id = e.id and v.starts_at > e.after_at
              and v.status not in ('cancelled', 'no_show', 'moved')) nx
      from e
  )
  select w.id, w.br, w.full_name, w.phone, w.card_number, w.m, (w.last_at at time zone 'Asia/Tashkent')::date, w.due, w.wk, w.nx,
         w.nx is not null
    from w join orgs o on o.id = _org
   where _today >= w.wk - 1 and w.due >= o.recall_start
     and (w.nx is null or (w.nx at time zone 'Asia/Tashkent')::date > w.wk + 13)
   order by w.due, w.full_name
$$;
