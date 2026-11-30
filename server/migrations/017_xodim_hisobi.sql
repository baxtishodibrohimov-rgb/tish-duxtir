-- =====================================================================
-- Kontragentlar bo'limlari va xodim hisobi:
--   * Shifokor / hamshira kontragenti dasturdagi xodimga bog'lanadi (member_user_id).
--   * Hisoblangan: orgs.payroll_start (1-dekabr 2026) dan avtomatik — shifokorga to'lovlardan, hamshiraga ishlagan kunlardan.
--     Shu sanagacha qo'lda kiritilgan hisoblar va to'lovlar — "eski qoldiq".
--   * "Kommunal" va "Soliq" turlari (bo'lmasa) yaratiladi.
-- =====================================================================
alter table counterparties add column if not exists member_user_id uuid references users(id) on delete set null;
create unique index if not exists counterparties_member on counterparties (org_id, member_user_id) where member_user_id is not null;
alter table orgs add column if not exists payroll_start date not null default '2026-12-01';

-- Ismi aynan bir xil bo'lgan xodimga avtomatik bog'lash (faqat bittasi mos kelsa).
update counterparties c set member_user_id = x.user_id
  from (select c2.id, min(m.user_id::text)::uuid as user_id
          from counterparties c2 join members m on m.org_id = c2.org_id and lower(btrim(m.full_name)) = lower(btrim(c2.name))
         where c2.type in ('doctor', 'assistant') and c2.member_user_id is null
         group by c2.id having count(*) = 1) x
 where c.id = x.id
   and not exists (select 1 from counterparties o where o.org_id = c.org_id and o.member_user_id = x.user_id);

insert into counterparty_types (org_id, name, position)
select o.id, t.name, t.pos from orgs o cross join (values ('Kommunal', 10), ('Soliq', 11)) t(name, pos)
 where not exists (select 1 from counterparty_types ct where ct.org_id = o.id and lower(btrim(ct.name)) = lower(t.name));
