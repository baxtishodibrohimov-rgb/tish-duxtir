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
