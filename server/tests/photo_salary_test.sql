-- Rasm va oylik: photo_ok — shu kungi ishga rasm bormi.
\set ON_ERROR_STOP 1
insert into users (id, email, password_hash, full_name) values ('00000000-0000-0000-0000-00000007a7f1', 'ph-doc@test', 'x', 'Doktor'), ('00000000-0000-0000-0000-00000007a7f2', 'ph-doc2@test', 'x', 'Doktor 2');
insert into orgs (id, name) values ('1f200000-0000-0000-0000-000000000001', 'PH klinika');
insert into branches (id, org_id, name) values ('bf200000-0000-0000-0000-000000000001', '1f200000-0000-0000-0000-000000000001', 'Markaz');
insert into patients (id, org_id, card_number, last_name, first_name) values ('9f200000-0000-0000-0000-000000000001', '1f200000-0000-0000-0000-000000000001', '1', 'Rasm', 'Bemor');
create or replace function pg_temp.ok(_d date, _u text default 'f1') returns boolean language sql as $$ select photo_ok('9f200000-0000-0000-0000-000000000001', ('00000000-0000-0000-0000-00000007a7' || _u)::uuid, _d) $$;
create or replace function pg_temp.f(_kind text, _created timestamptz, _taken timestamptz default null, _for date default null) returns void language sql as $$
  insert into record_files (org_id, patient_id, kind, storage_path, created_at, taken_at, for_day) values ('1f200000-0000-0000-0000-000000000001', '9f200000-0000-0000-0000-000000000001', _kind, 'x', _created, _taken, _for) $$;
insert into money_moves (org_id, kind, cashbox_id, amount, patient_id, doctor_id, moved_at)
  select '1f200000-0000-0000-0000-000000000001', 'income', (select id from cashboxes where branch_id = 'bf200000-0000-0000-0000-000000000001' limit 1), 100000, '9f200000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-00000007a7f1', d::timestamptz
    from unnest(array['2026-05-01 12:00+05', '2026-05-05 12:00+05']) d;
do $$ begin assert not pg_temp.ok('2026-05-01'), 'rasm yo‘q'; end $$;
select pg_temp.f('audio', '2026-05-01 13:00+05'), pg_temp.f('file', '2026-05-01 13:00+05');
do $$ begin assert not pg_temp.ok('2026-05-01'), 'hujjat va ovoz rasm emas'; end $$;
\echo OK: rasmsiz ish — kutilmoqda, hujjat hisobga o‘tmaydi
begin; select pg_temp.f('image', '2026-05-03 10:00+05');
do $$ begin assert pg_temp.ok('2026-05-01'), '2 kun keyin yuklandi'; assert not pg_temp.ok('2026-05-05'), 'eski rasm yangi ishga o‘tmaydi'; end $$; rollback;
\echo OK: keyin yuklangan rasm oxirgi ishga, eski rasm yangi ishga emas
begin; select pg_temp.f('image', '2026-05-05 23:30+05');
do $$ begin assert not pg_temp.ok('2026-05-01'), 'orada yangi ish bor'; assert pg_temp.ok('2026-05-05'), 'kechqurun ham shu kun'; end $$; rollback;
begin; select pg_temp.f('image', '2026-05-09 10:00+05', null, '2026-05-01');
do $$ begin assert pg_temp.ok('2026-05-01'), 'kun tanlangan'; assert not pg_temp.ok('2026-05-05'), 'faqat o‘sha kun'; end $$; rollback;
\echo OK: kun tanlab yuklansa — faqat o‘sha ishga
begin; select pg_temp.f('xray', '2026-05-09 10:00+05', '2026-05-01 11:00+05');
do $$ begin assert pg_temp.ok('2026-05-01'), 'agent rentgeni'; assert not pg_temp.ok('2026-05-05'), 'agent rasmi kechikmaydi'; end $$; rollback;
begin; insert into photo_waivers (org_id, patient_id, doctor_id, day) values ('1f200000-0000-0000-0000-000000000001', '9f200000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-00000007a7f1', '2026-05-01');
do $$ begin assert pg_temp.ok('2026-05-01'), 'rasmsiz hisoblash'; assert not pg_temp.ok('2026-05-01', 'f2'), 'boshqa shifokorga emas'; end $$; rollback;
\echo OK: agent rasmi — olingan kuni, «rasmsiz hisoblash» — faqat o‘sha shifokorga
