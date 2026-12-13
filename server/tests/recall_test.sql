-- Bemor chaqirish ro'yxati.
\set ON_ERROR_STOP 1
insert into users (id, email, password_hash, full_name) values ('00000000-0000-0000-0000-0000000000f1', 'rc-owner@test', 'x', 'Ega');
select set_config('app.user_id', '00000000-0000-0000-0000-0000000000f1', false);
insert into orgs (id, name, recall_start) values ('1f100000-0000-0000-0000-000000000001', 'RC klinika', '2026-01-01');
insert into branches (id, org_id, name) values ('bf100000-0000-0000-0000-000000000001', '1f100000-0000-0000-0000-000000000001', 'Markaz');
-- 1 oylik status (org yaratilganda avtomatik qo'shiladi)
create temp table s1 as select id from patient_statuses where org_id = '1f100000-0000-0000-0000-000000000001' and reminder_months = 1;
insert into patients (id, org_id, card_number, last_name, first_name, status_ids) values
  ('9f100000-0000-0000-0000-000000000001', '1f100000-0000-0000-0000-000000000001', '1', 'Statusli', 'A', array[(select id from s1)]),
  ('9f100000-0000-0000-0000-000000000002', '1f100000-0000-0000-0000-000000000001', '2', 'Statussiz', 'B', '{}'),
  ('9f100000-0000-0000-0000-000000000003', '1f100000-0000-0000-0000-000000000001', '3', 'Yozilgan', 'C', array[(select id from s1)]);
-- Status ancha oldin berilgan (hisob oxirgi tashrifdan).
update patients set reminder_since = null where org_id = '1f100000-0000-0000-0000-000000000001';
-- Oxirgi tashrif 2026-01-02 (juma) → chaqirish 2026-02-02 (dushanba), hafta 02.02–08.02, ro'yxatga 01.02 (yakshanba) kiradi.
insert into visits (org_id, branch_id, patient_id, starts_at, ends_at, status) values
  ('1f100000-0000-0000-0000-000000000001', 'bf100000-0000-0000-0000-000000000001', '9f100000-0000-0000-0000-000000000001', '2026-01-02 10:00+05', '2026-01-02 11:00+05', 'completed'),
  ('1f100000-0000-0000-0000-000000000001', 'bf100000-0000-0000-0000-000000000001', '9f100000-0000-0000-0000-000000000002', '2026-01-02 10:00+05', '2026-01-02 11:00+05', 'completed'),
  ('1f100000-0000-0000-0000-000000000001', 'bf100000-0000-0000-0000-000000000001', '9f100000-0000-0000-0000-000000000003', '2026-01-02 10:00+05', '2026-01-02 11:00+05', 'completed'),
  -- C keyingi haftaga (13.02) yozilgan — hisoblanadi
  ('1f100000-0000-0000-0000-000000000001', 'bf100000-0000-0000-0000-000000000001', '9f100000-0000-0000-0000-000000000003', '2099-01-01 10:00+05', '2099-01-01 11:00+05', 'planned');
do $$ begin
  assert (select count(*) from recall_list('1f100000-0000-0000-0000-000000000001', '2026-01-31')) = 0, 'shanba — hali yo''q';
  assert (select count(*) from recall_list('1f100000-0000-0000-0000-000000000001', '2026-02-01')) = 2, 'yakshanba — A va C (C 3 haftadan keyinga yozilgan)';
  assert (select late from recall_list('1f100000-0000-0000-0000-000000000001', '2026-02-01') where card_number = '3'), 'C — kech yozilgan';
  assert not exists (select 1 from recall_list('1f100000-0000-0000-0000-000000000001', '2026-02-01') where card_number = '2'), 'statussiz chiqmaydi';
end $$;
-- C ni to'g'ri haftaga ko'chirish: 2026-02-10 (keyingi hafta) → ro'yxatdan chiqadi; A ni 2026-02-05 ga yozish → chiqadi.
update visits set starts_at = '2026-02-10 10:00+05', ends_at = '2026-02-10 11:00+05' where patient_id = '9f100000-0000-0000-0000-000000000003' and status = 'planned';
do $$ begin
  assert (select count(*) from recall_list('1f100000-0000-0000-0000-000000000001', '2026-02-01')) = 1, 'faqat A qoldi';
end $$;
\echo OK: chaqirish ro‘yxati — yakshanbadan, statussiz chiqmaydi, 2 hafta ichida yozilsa chiqadi, kech yozilsa qoladi
-- Qo'lda belgilangan chaqirish sanasi: tashrifsiz bemor ham ro'yxatga tushadi; qabulga yozilsa chiqadi.
do $$ declare o uuid; pid uuid; n int; begin
  select org_id into o from patients limit 1;
  insert into patients (org_id, last_name, first_name, recall_on) values (o, 'Qolda', 'Sana', current_date + 3) returning id into pid;
  select count(*) into n from recall_list(o, current_date + 3) r where r.patient_id = pid and r.months is null;
  assert n = 1, 'qo''lda sana — ro''yxatda';
  select count(*) into n from recall_list(o, current_date - 30) r where r.patient_id = pid;
  assert n = 0, 'hali erta — ro''yxatda yo''q';
  insert into visits (org_id, branch_id, patient_id, starts_at, ends_at, status)
    select o, (select id from branches where org_id = o limit 1), pid, now() + interval '4 days', now() + interval '4 days 30 minutes', 'planned';
  select count(*) into n from recall_list(o, current_date + 3) r where r.patient_id = pid;
  assert n = 0, 'qabulga yozildi — chiqdi';
end $$;
\echo OK: qo‘lda belgilangan chaqirish sanasi
-- Status bugun berilsa — bugundan N oy; tashrifi bo'lmasa ham. Filial — oxirgi tashrif filiali.
do $$ declare o uuid := '1f100000-0000-0000-0000-000000000001'; pid uuid; b2 uuid; r record; begin
  insert into branches (org_id, name) values (o, 'Ikkinchi') returning id into b2;
  insert into patients (org_id, last_name, first_name) values (o, 'Yangi', 'Status') returning id into pid;
  update patients set status_ids = array[(select id from patient_statuses where org_id = o and reminder_months = 1)] where id = pid;
  assert (select reminder_since is not null from patients where id = pid), 'status berilgan vaqt yozildi';
  select * into r from recall_list(o, ((now() at time zone 'Asia/Tashkent')::date + 40)) x where x.patient_id = pid;
  assert r.due = ((now() at time zone 'Asia/Tashkent')::date + interval '1 month')::date, 'bugundan 1 oy';
  insert into visits (org_id, branch_id, patient_id, starts_at, ends_at, status) values (o, b2, pid, now() - interval '1 hour', now() - interval '30 minutes', 'completed');
  select * into r from recall_list(o, ((now() at time zone 'Asia/Tashkent')::date + 40)) x where x.patient_id = pid;
  assert r.branch_id = b2, 'oxirgi tashrif filiali';
end $$;
\echo OK: status bugun berilsa bugundan hisoblanadi; filial — oxirgi tashrif filiali
