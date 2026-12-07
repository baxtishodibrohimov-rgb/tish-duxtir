-- =====================================================================
-- Bemor kartasida qo'lda belgilangan chaqirish sanasi (aniq sana yoki "N haftadan keyin").
--   Belgilangan bo'lsa — statusdagi "N oydan keyin" hisobidan ustun turadi; oxirgi tashrif bo'lmasa ham ishlaydi.
--   Bemor sana belgilangandan keyin qabulga yozilsa — ro'yxatdan chiqadi (hozirgi qoida bilan bir xil).
-- =====================================================================
alter table patients add column if not exists recall_on date;
alter table patients add column if not exists recall_set_at timestamptz;

create or replace function patients_recall_set() returns trigger language plpgsql as $$
begin
  if new.recall_on is distinct from old.recall_on then new.recall_set_at := case when new.recall_on is null then null else now() end; end if;
  return new;
end $$;
create or replace function patients_recall_ins() returns trigger language plpgsql as $$
begin
  if new.recall_on is not null then new.recall_set_at := now(); end if;
  return new;
end $$;
drop trigger if exists patients_recall_set on patients;
create trigger patients_recall_set before update of recall_on on patients for each row execute function patients_recall_set();
drop trigger if exists patients_recall_ins on patients;
create trigger patients_recall_ins before insert on patients for each row execute function patients_recall_ins();

-- months = null — qo'lda belgilangan sana.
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
     where pt.org_id = _org and pt.deleted_at is null and pt.recall_on is null
       and pt.status_ids && (select coalesce(array_agg(id), '{}') from st)
  ), lv as (
    select p.*, (select max(v.starts_at) from visits v where v.patient_id = p.id and v.starts_at < now()
                   and v.status not in ('cancelled', 'no_show', 'moved')) last_at
      from p
  ), d as (
    select lv.id, lv.home_branch_id, lv.full_name, lv.phone, lv.card_number, lv.m, lv.last_at,
           ((lv.last_at at time zone 'Asia/Tashkent')::date + make_interval(months => lv.m))::date due, lv.last_at after_at
      from lv where lv.last_at is not null
    union all
    select pt.id, pt.home_branch_id, pt.full_name, pt.phone, pt.card_number, null::int,
           (select max(v.starts_at) from visits v where v.patient_id = pt.id and v.starts_at < now() and v.status not in ('cancelled', 'no_show', 'moved')),
           pt.recall_on, pt.recall_set_at
      from patients pt where pt.org_id = _org and pt.deleted_at is null and pt.recall_on is not null
  ), w as (
    select d.*, (d.due - (extract(isodow from d.due)::int - 1))::date wk,
           (select min(v.starts_at) from visits v where v.patient_id = d.id and v.starts_at > d.after_at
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
