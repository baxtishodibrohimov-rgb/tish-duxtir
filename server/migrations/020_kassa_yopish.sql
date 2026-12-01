-- =====================================================================
-- 1) Hamshiralar: har birining o'z kunlik summasi va obedi; "ishladi" + "Tasdiqlash" → kassadan darhol xarajat.
-- 2) Kunlik kassani yopish: yopilgan kunga kirim/xarajat qo'shib, o'zgartirib, o'chirib bo'lmaydi.
-- 3) Rasmlar arxivi: serverda hech narsa qolmasin — standart saqlash muddati 0 kun.
-- =====================================================================
alter table members add column if not exists lunch bigint not null default 0 check (lunch >= 0);
update members m set lunch = o.nurse_lunch from orgs o
 where o.id = m.org_id and m.lunch = 0 and o.nurse_lunch > 0 and (m.role = 'assistant' or m.daily_rate > 0);

alter table staff_attendance add column if not exists confirmed_at timestamptz;
alter table staff_attendance add column if not exists confirmed_by uuid references users(id) on delete set null;
alter table staff_attendance add column if not exists move_id uuid references money_moves(id) on delete set null;
-- Avvalgi belgilar (tasdiqlash yo'q edi) — tasdiqlangan deb hisoblanadi, kassaga ta'sir qilmaydi.
update staff_attendance set confirmed_at = created_at where confirmed_at is null;

create table if not exists cash_closings (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references orgs(id) on delete cascade,
  branch_id  uuid not null references branches(id) on delete cascade,
  close_date date not null,
  totals     jsonb not null default '{}'::jsonb,     -- har bir kassa: boshida, kirim, chiqim, oxirida
  closed_by  uuid references users(id) on delete set null,
  closed_at  timestamptz not null default now(),
  unique (branch_id, close_date)
);

-- Yopilgan kunga pul harakati qo'shish / o'zgartirish / o'chirish taqiqlanadi.
create or replace function money_moves_closed_day() returns trigger language plpgsql as $$
declare d date; b uuid;
begin
  if tg_op in ('UPDATE', 'DELETE') then
    d := (old.moved_at at time zone 'Asia/Tashkent')::date; b := old.branch_id;
    if exists (select 1 from cash_closings where branch_id = b and close_date = d) then
      raise exception 'Kassa % kuni uchun yopilgan — o‘zgartirib bo‘lmaydi', to_char(d, 'DD.MM.YYYY');
    end if;
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    d := (new.moved_at at time zone 'Asia/Tashkent')::date;
    b := coalesce(new.branch_id, (select branch_id from cashboxes where id = new.cashbox_id));
    if exists (select 1 from cash_closings where branch_id = b and close_date = d) then
      raise exception 'Kassa % kuni uchun yopilgan — bu sanaga yozib bo‘lmaydi', to_char(d, 'DD.MM.YYYY');
    end if;
  end if;
  return coalesce(new, old);
end $$;
drop trigger if exists money_moves_closed_day on money_moves;
create trigger money_moves_closed_day before insert or update or delete on money_moves for each row execute function money_moves_closed_day();

alter table orgs alter column archive_keep_days set default 0;
update orgs set archive_keep_days = 0 where archive_keep_days = 7;
