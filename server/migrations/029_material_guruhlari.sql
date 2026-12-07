-- =====================================================================
-- Ombordagi material guruhlari (Gigiyena, Anesteziya, ...): bir material bir nechta guruhda bo'la oladi.
--   Bajarilgan ish sozlamasida "Ombor guruhidan qo'shish" — guruh tanlanadi, ichidan keraklilari ishga qo'shiladi.
--   Ishdagi eski (qo'lda tuzilgan) guruhlar o'zgarmaydi.
-- =====================================================================
create table if not exists mat_groups (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references orgs(id) on delete cascade,
  name       text not null check (length(trim(name)) > 0),
  position   int not null default 0,
  created_at timestamptz not null default now()
);
create table if not exists mat_group_items (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references orgs(id) on delete cascade,
  mat_group_id uuid not null references mat_groups(id) on delete cascade,
  product_id   uuid not null references products(id) on delete cascade,
  qty          numeric(14,3) not null default 1 check (qty > 0),
  position     int not null default 0,
  unique (mat_group_id, product_id)
);
create index if not exists mat_group_items_group on mat_group_items (mat_group_id, position);
alter table work_mat_groups add column if not exists mat_group_id uuid references mat_groups(id) on delete set null;
