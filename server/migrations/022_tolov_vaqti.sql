-- =====================================================================
-- To'lov vaqti qurilma soatiga bog'liq bo'lmasin: soati noto'g'ri kompyuterdan kiritilgan to'lov
-- kelajak vaqt bilan yozilib, boshqa kunga tushib qolardi.
--   * Kelajakdagi vaqt (server vaqtidan 10 daqiqadan ko'p oldinda) — server vaqti bilan almashtiriladi.
--   * Avval shunday yozilgan to'lovlar — yozilgan paytiga (created_at) qaytariladi.
-- =====================================================================
create or replace function money_moves_no_future() returns trigger language plpgsql as $$
begin
  if new.moved_at > now() + interval '10 minutes' then new.moved_at := now(); end if;
  return new;
end $$;
drop trigger if exists money_moves_a_no_future on money_moves;
-- Nom "a_" bilan — yopilgan kun tekshiruvidan (money_moves_closed_day) oldin ishlaydi.
create trigger money_moves_a_no_future before insert or update of moved_at on money_moves for each row execute function money_moves_no_future();

update money_moves set moved_at = created_at
 where moved_at > created_at + interval '10 minutes'
   and not exists (select 1 from cash_closings k where k.branch_id = money_moves.branch_id
                    and k.close_date in ((moved_at at time zone 'Asia/Tashkent')::date, (created_at at time zone 'Asia/Tashkent')::date));
