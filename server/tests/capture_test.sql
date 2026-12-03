-- Rasm agenti: rasm olingan vaqtga mos "Rasm olish" sessiyasi.
\set ON_ERROR_STOP 1
insert into users (id, email, password_hash, full_name) values ('00000000-0000-0000-0000-0000000000e7', 'cap-owner@test', 'x', 'Ega');
insert into orgs (id, name) values ('a7a70000-0000-0000-0000-000000000001', 'Rasm klinika');
insert into branches (id, org_id, name) values
  ('a7b70000-0000-0000-0000-000000000001', 'a7a70000-0000-0000-0000-000000000001', 'A'),
  ('a7b70000-0000-0000-0000-000000000002', 'a7a70000-0000-0000-0000-000000000001', 'B');
insert into patients (id, org_id, card_number, last_name) values
  ('a7c70000-0000-0000-0000-000000000001', 'a7a70000-0000-0000-0000-000000000001', '1', 'Birinchi'),
  ('a7c70000-0000-0000-0000-000000000002', 'a7a70000-0000-0000-0000-000000000001', '2', 'Ikkinchi');
-- 1-bemor: 10:00–10:20 (tugatildi), 2-bemor: 10:20 dan, yopilmagan, oxirgi rasm 10:30.
insert into capture_sessions (id, org_id, branch_id, patient_id, started_at, ended_at, last_file_at) values
  ('a7d70000-0000-0000-0000-000000000001', 'a7a70000-0000-0000-0000-000000000001', 'a7b70000-0000-0000-0000-000000000001', 'a7c70000-0000-0000-0000-000000000001', '2026-12-01 10:00+05', '2026-12-01 10:20+05', null),
  ('a7d70000-0000-0000-0000-000000000002', 'a7a70000-0000-0000-0000-000000000001', 'a7b70000-0000-0000-0000-000000000001', 'a7c70000-0000-0000-0000-000000000002', '2026-12-01 10:20+05', null, '2026-12-01 10:30+05');
do $$
declare b uuid := 'a7b70000-0000-0000-0000-000000000001';
begin
  assert capture_session_for(b, '2026-12-01 09:50+05') is null, '10 daqiqa oldin — hech kimga';
  assert capture_session_for(b, '2026-12-01 09:59+05') = 'a7d70000-0000-0000-0000-000000000001', 'tugmadan 1 daqiqa oldin — 1-bemor';
  assert capture_session_for(b, '2026-12-01 10:10+05') = 'a7d70000-0000-0000-0000-000000000001', '10:10 — 1-bemor (kechikib kelsa ham)';
  assert capture_session_for(b, '2026-12-01 10:19:30+05') = 'a7d70000-0000-0000-0000-000000000002', 'ustma-ust — keyingisi';
  assert capture_session_for(b, '2026-12-01 11:25+05') = 'a7d70000-0000-0000-0000-000000000002', 'oxirgi rasmdan 55 daqiqa — hali ochiq';
  assert capture_session_for(b, '2026-12-01 11:35+05') is null, 'oxirgi rasmdan 1 soatdan ko''p — yopilgan';
  assert capture_session_for('a7b70000-0000-0000-0000-000000000002', '2026-12-01 10:10+05') is null, 'boshqa filial';
  raise notice 'OK: rasm agenti sessiyasi';
end $$;
