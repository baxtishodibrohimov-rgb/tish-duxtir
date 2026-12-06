-- Shifokor ulushi kassaga tushgan to'lovdan, praysga proporsional.
\set ON_ERROR_STOP 1
insert into users (id, email, password_hash, full_name) values ('00000000-0000-0000-0000-0000000000e1', 'ps-owner@test', 'x', 'Ega');
select set_config('app.user_id', '00000000-0000-0000-0000-0000000000e1', false);
insert into orgs (id, name, doctor_share_percent) values ('1e100000-0000-0000-0000-000000000001', 'PS klinika', 30);
insert into branches (id, org_id, name) values ('be100000-0000-0000-0000-000000000001', '1e100000-0000-0000-0000-000000000001', 'Markaz');
insert into members (org_id, user_id, role, full_name) values ('1e100000-0000-0000-0000-000000000001', app_uid(), 'owner', 'Ega');
insert into price_categories (id, org_id, name) values ('ce100000-0000-0000-0000-000000000001', '1e100000-0000-0000-0000-000000000001', 'Terapiya');
insert into price_items (id, org_id, category_id, name, price, doctor_share_type, doctor_share) values
  ('1f100000-0000-0000-0000-000000000001', '1e100000-0000-0000-0000-000000000001', 'ce100000-0000-0000-0000-000000000001', 'Kanal', 350000, 'sum', 120000);
insert into patients (id, org_id, card_number, last_name, first_name) values
  ('9e100000-0000-0000-0000-000000000001', '1e100000-0000-0000-0000-000000000001', '1', 'Aliyev', 'Vali'),
  ('9e100000-0000-0000-0000-000000000002', '1e100000-0000-0000-0000-000000000001', '2', 'Avans', 'Bemor');
create temp table bx as select id from cashboxes where branch_id = 'be100000-0000-0000-0000-000000000001' limit 1;
create or replace function pg_temp.pay(_p uuid, _kind text, _amt bigint, _at timestamptz) returns uuid language sql as $$
  insert into money_moves (org_id, kind, cashbox_id, amount, patient_id, moved_at)
  values ('1e100000-0000-0000-0000-000000000001', _kind, (select id from bx), _amt, _p, _at) returning id $$;
create or replace function pg_temp.share(_d date) returns bigint language sql as $$
  select coalesce(sum(o_share), 0) from payment_doctor_shares('1e100000-0000-0000-0000-000000000001', 'be100000-0000-0000-0000-000000000001', _d, _d) $$;

insert into acts (id, org_id, branch_id, patient_id, act_date, status, created_at) values
  ('ae100000-0000-0000-0000-000000000001', '1e100000-0000-0000-0000-000000000001', 'be100000-0000-0000-0000-000000000001', '9e100000-0000-0000-0000-000000000001', '2026-05-01', 'draft', '2026-05-01 10:00+05');
insert into act_items (act_id, price_item_id, name, qty, price) values ('ae100000-0000-0000-0000-000000000001', '1f100000-0000-0000-0000-000000000001', 'Kanal', 1, 350000);
update acts set status = 'closed' where id = 'ae100000-0000-0000-0000-000000000001';

select pg_temp.pay('9e100000-0000-0000-0000-000000000001', 'income', 200000, '2026-05-01 12:00+05');
do $$ begin assert pg_temp.share('2026-05-01') = 68571, format('200 000 → 68 571, %s', pg_temp.share('2026-05-01')); end $$;
\echo OK: 350 000 ishdan 200 000 to‘lov → 68 571
select pg_temp.pay('9e100000-0000-0000-0000-000000000001', 'income', 150000, '2026-05-03 12:00+05');
do $$ begin assert pg_temp.share('2026-05-03') = 51429, format('qolgan 150 000 → 51 429, %s', pg_temp.share('2026-05-03')); end $$;
\echo OK: qolgan 150 000 → 51 429 (jami 120 000)
-- Ortiqcha to'lov — ish yopilgan, umumiy 30%.
select pg_temp.pay('9e100000-0000-0000-0000-000000000001', 'income', 100000, '2026-05-04 12:00+05');
do $$ begin assert pg_temp.share('2026-05-04') = 30000, format('ishsiz → 30%%, %s', pg_temp.share('2026-05-04')); end $$;
\echo OK: ishga to‘g‘ri kelmagan to‘lov — umumiy foiz
-- Qaytarish: avval avansdan (−30 000).
select pg_temp.pay('9e100000-0000-0000-0000-000000000001', 'refund', 100000, '2026-05-05 12:00+05');
do $$ begin assert pg_temp.share('2026-05-05') = -30000, format('qaytarish −30 000, %s', pg_temp.share('2026-05-05')); end $$;
\echo OK: qaytarish teskari
-- Avans: ish yo'q paytda 30%, keyin ish yozilsa qayta hisoblanmaydi.
select pg_temp.pay('9e100000-0000-0000-0000-000000000002', 'income', 350000, '2026-05-06 09:00+05');
insert into acts (id, org_id, branch_id, patient_id, act_date, status, created_at) values
  ('ae100000-0000-0000-0000-000000000002', '1e100000-0000-0000-0000-000000000001', 'be100000-0000-0000-0000-000000000001', '9e100000-0000-0000-0000-000000000002', '2026-05-06', 'draft', '2026-05-06 11:00+05');
insert into act_items (act_id, price_item_id, name, qty, price) values ('ae100000-0000-0000-0000-000000000002', '1f100000-0000-0000-0000-000000000001', 'Kanal', 1, 350000);
update acts set status = 'closed' where id = 'ae100000-0000-0000-0000-000000000002';
do $$ begin assert pg_temp.share('2026-05-06') = 120000, format('shu kuni yozilgan ish — prays 120 000, %s', pg_temp.share('2026-05-06')); end $$;
\echo OK: to‘lov ishdan oldin kiritilsa ham, shu kungi ishga bog‘lanadi
-- Oldingi kundagi avans: umumiy foiz, keyin ish yozilsa ikki marta hisoblanmaydi.
insert into patients (id, org_id, card_number, last_name, first_name) values ('9e100000-0000-0000-0000-000000000003', '1e100000-0000-0000-0000-000000000001', '3', 'Oldin', 'Tolagan');
select pg_temp.pay('9e100000-0000-0000-0000-000000000003', 'income', 350000, '2026-05-07 09:00+05');
insert into acts (id, org_id, branch_id, patient_id, act_date, status, created_at) values
  ('ae100000-0000-0000-0000-000000000003', '1e100000-0000-0000-0000-000000000001', 'be100000-0000-0000-0000-000000000001', '9e100000-0000-0000-0000-000000000003', '2026-05-08', 'draft', '2026-05-08 11:00+05');
insert into act_items (act_id, price_item_id, name, qty, price) values ('ae100000-0000-0000-0000-000000000003', '1f100000-0000-0000-0000-000000000001', 'Kanal', 1, 350000);
update acts set status = 'closed' where id = 'ae100000-0000-0000-0000-000000000003';
do $$ begin
  assert pg_temp.share('2026-05-07') = 105000, format('oldingi kun avansi 30%%, %s', pg_temp.share('2026-05-07'));
  assert pg_temp.share('2026-05-08') = 0, 'keyingi kun — qayta hisoblanmaydi';
end $$;
\echo OK: oldingi kun avansi — umumiy foiz, ikki marta hisoblanmaydi
-- Texnik ulushi: ish 1 000 000, texnikka 400 000; bemor 500 000 to'ladi → 200 000.
insert into counterparties (id, org_id, type, name) values ('3e100000-0000-0000-0000-000000000001', '1e100000-0000-0000-0000-000000000001', 'technician', 'Akmal');
insert into patients (id, org_id, card_number, last_name, first_name) values ('9e100000-0000-0000-0000-000000000004', '1e100000-0000-0000-0000-000000000001', '4', 'Toj', 'Bemor');
insert into acts (id, org_id, branch_id, patient_id, act_date, status, created_at) values
  ('ae100000-0000-0000-0000-000000000004', '1e100000-0000-0000-0000-000000000001', 'be100000-0000-0000-0000-000000000001', '9e100000-0000-0000-0000-000000000004', '2026-05-10', 'draft', '2026-05-10 10:00+05');
insert into act_items (act_id, price_item_id, name, qty, price) values ('ae100000-0000-0000-0000-000000000004', '1f100000-0000-0000-0000-000000000001', 'Toj', 1, 1000000);
insert into lab_orders (org_id, branch_id, patient_id, act_id, work_name, technician_id, responsible_id, impression, due_date, tech_amount)
  values ('1e100000-0000-0000-0000-000000000001', 'be100000-0000-0000-0000-000000000001', '9e100000-0000-0000-0000-000000000004', 'ae100000-0000-0000-0000-000000000004',
          'Toj', '3e100000-0000-0000-0000-000000000001', app_uid(), 'scan', '2026-05-20', 400000);
update acts set status = 'closed' where id = 'ae100000-0000-0000-0000-000000000004';
select pg_temp.pay('9e100000-0000-0000-0000-000000000004', 'income', 500000, '2026-05-10 12:00+05');
do $$ declare t jsonb; begin
  select o_tech into t from payment_shares('1e100000-0000-0000-0000-000000000001', 'be100000-0000-0000-0000-000000000001', '2026-05-10', '2026-05-10');
  assert (t ->> '3e100000-0000-0000-0000-000000000001')::bigint = 200000, format('texnik 200 000, %s', t);
end $$;
\echo OK: texnik ulushi to‘lovga proporsional
-- Chegirma shifokor ulushini ham kamaytiradi: 350 000, ulush 120 000, chegirma 70 000 (20%) → to'liq to'lov 280 000 → 96 000.
insert into patients (id, org_id, card_number, last_name, first_name) values ('9e100000-0000-0000-0000-000000000005', '1e100000-0000-0000-0000-000000000001', '5', 'Chegirma', 'Bemor');
insert into acts (id, org_id, branch_id, patient_id, act_date, status, created_at, discount) values
  ('ae100000-0000-0000-0000-000000000005', '1e100000-0000-0000-0000-000000000001', 'be100000-0000-0000-0000-000000000001', '9e100000-0000-0000-0000-000000000005', '2026-05-12', 'draft', '2026-05-12 10:00+05', 70000);
insert into act_items (act_id, price_item_id, name, qty, price) values ('ae100000-0000-0000-0000-000000000005', '1f100000-0000-0000-0000-000000000001', 'Kanal', 1, 350000);
update acts set status = 'closed' where id = 'ae100000-0000-0000-0000-000000000005';
select pg_temp.pay('9e100000-0000-0000-0000-000000000005', 'income', 140000, '2026-05-12 12:00+05');
select pg_temp.pay('9e100000-0000-0000-0000-000000000005', 'income', 140000, '2026-05-13 12:00+05');
do $$ begin
  assert pg_temp.share('2026-05-12') = 48000, format('yarmi 48 000, %s', pg_temp.share('2026-05-12'));
  assert pg_temp.share('2026-05-13') = 48000, format('qolgani 48 000, %s', pg_temp.share('2026-05-13'));
end $$;
\echo OK: chegirma 20% — shifokor ulushi ham 20% kam (96 000)
-- Avans + lab ishi: avans 50 000 (oldingi kun), keyin ish 450 000 (texnikka 150 000), shu kuni 450 000 to'lov → texnikka to'liq 150 000.
insert into patients (id, org_id, card_number, last_name, first_name) values ('9e100000-0000-0000-0000-000000000006', '1e100000-0000-0000-0000-000000000001', '6', 'Avans', 'Lab');
select pg_temp.pay('9e100000-0000-0000-0000-000000000006', 'income', 50000, '2026-05-14 12:00+05');
insert into acts (id, org_id, branch_id, patient_id, act_date, status, created_at) values
  ('ae100000-0000-0000-0000-000000000006', '1e100000-0000-0000-0000-000000000001', 'be100000-0000-0000-0000-000000000001', '9e100000-0000-0000-0000-000000000006', '2026-05-20', 'draft', '2026-05-20 10:00+05');
insert into act_items (act_id, price_item_id, name, qty, price) values ('ae100000-0000-0000-0000-000000000006', '1f100000-0000-0000-0000-000000000001', 'Karonka', 3, 150000);
insert into lab_orders (org_id, branch_id, patient_id, act_id, work_name, technician_id, responsible_id, impression, due_date, tech_amount)
  values ('1e100000-0000-0000-0000-000000000001', 'be100000-0000-0000-0000-000000000001', '9e100000-0000-0000-0000-000000000006', 'ae100000-0000-0000-0000-000000000006',
          'Karonka', '3e100000-0000-0000-0000-000000000001', app_uid(), 'scan', '2026-05-27', 150000);
update acts set status = 'closed' where id = 'ae100000-0000-0000-0000-000000000006';
select pg_temp.pay('9e100000-0000-0000-0000-000000000006', 'income', 450000, '2026-05-20 12:00+05');
do $$ declare t bigint; begin
  select coalesce(sum((o_tech ->> '3e100000-0000-0000-0000-000000000001')::bigint), 0) into t
    from payment_shares('1e100000-0000-0000-0000-000000000001', 'be100000-0000-0000-0000-000000000001', '2026-05-20', '2026-05-20');
  assert t = 150000, format('avans bilan texnik 150 000, %s', t);
  assert pg_temp.share('2026-05-20') = (select coalesce(sum(o_share), 0) from payment_shares('1e100000-0000-0000-0000-000000000001', 'be100000-0000-0000-0000-000000000001', '2026-05-20', '2026-05-20')), 'shifokor ulushi o''zgarmaydi';
end $$;
\echo OK: avansdan yopilgan ish — texnikka to‘liq (150 000)
