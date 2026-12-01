-- =====================================================================
-- 1) Yangilanishdan oldin qo'yilgan va avtomatik "tasdiqlangan" bo'lib qolgan belgilar (kassaga chiqim yozilmagan) —
--    qayta tasdiqlanadigan holatga qaytadi.
-- 2) Kassa yopilmagan kunlar uchun eslatma shu sanadan boshlab hisoblanadi.
-- =====================================================================
update staff_attendance set confirmed_at = null, confirmed_by = null
 where move_id is null and confirmed_at is not null and work_date >= '2026-12-01';

alter table orgs add column if not exists cash_close_start date not null default '2026-12-01';
