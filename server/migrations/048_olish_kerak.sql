-- «Olish kerak»: klinika uchun sotib olinadigan narsalar ro'yxati — har filialga alohida, xodimlar o'zi yozadi.
create table if not exists shopping_items (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references orgs(id) on delete cascade,
  branch_id  uuid not null references branches(id) on delete cascade,
  name       text not null check (btrim(name) <> ''),
  qty        text,                      -- erkin matn: «2 ta», «1 quti»
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  bought_at  timestamptz,
  bought_by  uuid references users(id) on delete set null
);
create index if not exists shopping_items_branch on shopping_items (branch_id, created_at desc);
