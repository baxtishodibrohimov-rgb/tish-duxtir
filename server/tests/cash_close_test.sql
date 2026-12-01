-- Kassani yopish: yopilgan kunga yozib / o'zgartirib / o'chirib bo'lmaydi.
\set ON_ERROR_STOP 1
insert into users (id, email, password_hash, full_name) values ('00000000-0000-0000-0000-0000000000c1', 'cc-owner@test', 'x', 'Ega');
select set_config('app.user_id', '00000000-0000-0000-0000-0000000000c1', false);
insert into orgs (id, name) values ('1c100000-0000-0000-0000-000000000001', 'CC klinika');
insert into branches (id, org_id, name) values ('bc100000-0000-0000-0000-000000000001', '1c100000-0000-0000-0000-000000000001', 'Markaz');
create temp table bx as select id from cashboxes where branch_id = 'bc100000-0000-0000-0000-000000000001' limit 1;
insert into money_moves (id, org_id, kind, cashbox_id, amount, moved_at) values
  ('ec100000-0000-0000-0000-000000000001', '1c100000-0000-0000-0000-000000000001', 'income', (select id from bx), 100000, '2026-06-01 10:00+05');
insert into cash_closings (org_id, branch_id, close_date) values ('1c100000-0000-0000-0000-000000000001', 'bc100000-0000-0000-0000-000000000001', '2026-06-01');
do $$ begin
  begin
    insert into money_moves (org_id, kind, cashbox_id, amount, moved_at) values ('1c100000-0000-0000-0000-000000000001', 'income', (select id from bx), 5000, '2026-06-01 18:00+05');
    raise exception 'yozildi — xato';
  exception when raise_exception then if sqlerrm not like '%yopilgan%' then raise; end if; end;
  begin
    delete from money_moves where id = 'ec100000-0000-0000-0000-000000000001';
    raise exception 'o''chdi — xato';
  exception when raise_exception then if sqlerrm not like '%yopilgan%' then raise; end if; end;
  begin
    update money_moves set moved_at = '2026-06-02 10:00+05' where id = 'ec100000-0000-0000-0000-000000000001';
    raise exception 'ko''chdi — xato';
  exception when raise_exception then if sqlerrm not like '%yopilgan%' then raise; end if; end;
  insert into money_moves (org_id, kind, cashbox_id, amount, moved_at) values ('1c100000-0000-0000-0000-000000000001', 'income', (select id from bx), 5000, '2026-06-02 10:00+05');
end $$;
\echo OK: yopilgan kunga yozib, o‘zgartirib, o‘chirib bo‘lmaydi; keyingi kun ochiq
