-- =====================================================================
-- Shaxsiy akkauntlar: har bir xodim o'z logini bilan kiradi.
--   * cashbox.pay — «To'lov qabul qilish»: bemordan pul oladi, umumiy kassani ko'rmaydi (shifokorga standart yoqilgan).
--   * users.last_seen_at — oxirgi faollik (egasi xodimlar ro'yxatida ko'radi).
--   * Xodim o'z profilidan Telegramini ulaydi: tg_link_codes endi foydalanuvchiga ham beriladi.
-- =====================================================================
alter table users add column if not exists last_seen_at  timestamptz;
alter table users add column if not exists telegram_name text;

alter table tg_link_codes alter column counterparty_id drop not null;
alter table tg_link_codes add column if not exists user_id uuid references users(id) on delete cascade;
alter table tg_link_codes drop constraint if exists tg_link_codes_target;
alter table tg_link_codes add constraint tg_link_codes_target check (num_nonnulls(counterparty_id, user_id) = 1);

-- server/src/perms.ts bilan bir xil.
create or replace function role_default_perm(_role text, _perm text)
returns boolean language sql immutable as $$
  select case _role
    when 'owner'       then true
    when 'admin'       then _perm in ('schedule.view','schedule.edit','patients.view','patients.edit','cashbox.view','cashbox.edit','cashbox.pay','warehouse.view','reports.view')
    when 'curator'     then _perm in ('schedule.view','patients.view','patients.edit','cashbox.view','cashbox.edit','cashbox.pay')
    when 'doctor'      then _perm in ('schedule.view','schedule.edit','patients.view','patients.edit','cashbox.pay','warehouse.view')
    when 'assistant'   then _perm in ('schedule.view','patients.view','warehouse.view')
    when 'storekeeper' then _perm in ('warehouse.view','warehouse.edit','warehouse.admin')
    else false
  end
$$;
