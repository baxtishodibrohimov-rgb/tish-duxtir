-- «Olish kerak» oynasida ikkinchi bo'lim — «Ishlar»: xodimlar bir-biriga yozadigan topshiriqlar (kimga — ixtiyoriy).
alter table shopping_items add column if not exists kind text not null default 'buy' check (kind in ('buy', 'task'));
alter table shopping_items add column if not exists assigned_to uuid references users(id) on delete set null;
