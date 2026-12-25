-- Claude (MCP) qo'ygan tovar rasmlari jurnali. products.image_path shu yozuvdagiga teng bo'lsa — rasm hali o'sha.
create table if not exists product_image_log (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references orgs(id) on delete cascade,
  product_id uuid not null references products(id) on delete cascade,
  image_path text not null,
  source_url text not null,
  who        text not null,
  created_at timestamptz not null default now()
);
create index if not exists product_image_log_product on product_image_log (product_id, image_path);
