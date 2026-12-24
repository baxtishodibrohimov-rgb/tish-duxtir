-- Rasm va oylik: bemorga rasm yuklanmasa, shifokor ulushi «rasm kutilmoqda» bo'lib turadi.
--   photo_since      — shu kundan eslatma: shifokor o'z hisobida va botda kutayotgan summani ko'radi (kassa hisobi o'zgarmaydi)
--   photo_hold_since — shu kundan rasmsiz ulush kassa hisobida ham (qarz) yozilmay turadi
-- Ikkalasi ham bo'sh bo'lsa — oylik avvalgidek.
alter table members add column if not exists photo_since date;
alter table members add column if not exists photo_hold_since date;

-- Rasm qaysi kungi ish uchun (keyin yuklanganda tanlanadi); bo'sh bo'lsa — olingan / yozuv / yuklangan kun.
alter table record_files add column if not exists for_day date;
create index if not exists record_files_patient on record_files (patient_id);

-- Rahbar «Rasmsiz hisoblash» bosgan bemor-kunlar.
create table if not exists photo_waivers (
  org_id     uuid not null references orgs(id) on delete cascade,
  patient_id uuid not null references patients(id) on delete cascade,
  doctor_id  uuid not null references users(id) on delete cascade,
  day        date not null,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  primary key (patient_id, doctor_id, day)
);

-- Bot eslatmasi har soat uchun bir marta.
create table if not exists photo_notes_sent (
  org_id  uuid not null references orgs(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  slot    text not null,
  sent_at timestamptz not null default now(),
  primary key (org_id, user_id, slot)
);

-- Shu shifokorning shu kungi bemoriga rasm bormi?
-- Qo'lda keyinroq yuklangan rasm — agar orada shu shifokorga boshqa tashrif / to'lov bo'lmagan bo'lsa — oxirgi ishga hisoblanadi.
create or replace function photo_ok(_patient uuid, _doctor uuid, _day date) returns boolean language sql stable as $$
  select exists (select 1 from photo_waivers w where w.patient_id = _patient and w.doctor_id = _doctor and w.day = _day)
      or exists (
        select 1 from (
          select f.taken_at is null and f.for_day is null as manual,
                 coalesce(f.for_day, (coalesce(f.taken_at, r.created_at, f.created_at) at time zone 'Asia/Tashkent')::date) d
            from record_files f left join treatment_records r on r.id = f.record_id
           where f.patient_id = _patient and f.kind in ('image', 'xray')) x
         where x.d = _day
            or (x.manual and x.d > _day
                and not exists (select 1 from money_moves m left join acts a on a.id = m.act_id
                                 where m.patient_id = _patient and m.kind = 'income' and coalesce(m.doctor_id, a.doctor_id) = _doctor
                                   and (m.moved_at at time zone 'Asia/Tashkent')::date > _day and (m.moved_at at time zone 'Asia/Tashkent')::date <= x.d)
                and not exists (select 1 from visits v where v.patient_id = _patient and v.doctor_id = _doctor and v.status = 'completed'
                                   and (v.starts_at at time zone 'Asia/Tashkent')::date > _day and (v.starts_at at time zone 'Asia/Tashkent')::date <= x.d)))
$$;
