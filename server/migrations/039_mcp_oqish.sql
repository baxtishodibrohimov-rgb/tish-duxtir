-- =====================================================================
-- Claude uchun MCP server: bazaga FAQAT O'QISH huquqi bor alohida foydalanuvchi.
--   * Rol parolsiz (nologin) yaratiladi; parol .env dagi MCP_DB_PASSWORD dan
--     API ishga tushganda o'rnatiladi (kodda ham, migratsiyada ham parol yo'q).
--   * Faqat SELECT. Har ulanish o'z-o'zidan "read only" va 5 soniya chegarasi bilan.
--   * Maxfiy ustunlar (parol xeshi, agent kaliti, ulash kodlari) ko'rinmaydi.
-- =====================================================================

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'tishduxtir_mcp') then
    create role tishduxtir_mcp nologin noinherit nosuperuser nocreatedb nocreaterole noreplication connection limit 10;
  end if;
end $$;

alter role tishduxtir_mcp set default_transaction_read_only = on;
alter role tishduxtir_mcp set statement_timeout = '5s';
alter role tishduxtir_mcp set idle_in_transaction_session_timeout = '10s';
alter role tishduxtir_mcp set timezone = 'Asia/Tashkent';

-- Rol faqat shu bazaga ulana oladi va hech narsa yarata olmaydi.
do $$ begin
  execute format('grant connect on database %I to tishduxtir_mcp', current_database());
end $$;
revoke create on schema public from tishduxtir_mcp;
grant usage on schema public to tishduxtir_mcp;

-- Hamma jadval va ko'rinishlarni o'qish.
grant select on all tables in schema public to tishduxtir_mcp;
-- Keyin qo'shiladigan jadvallar ham (migratsiyalarni bajaradigan egasi yaratganlari).
alter default privileges in schema public grant select on tables to tishduxtir_mcp;

-- Maxfiy ustunli jadvallar: butun jadval o'rniga faqat xavfsiz ustunlar.
do $$
declare
  t text; cols text;
  hide constant jsonb := '{
    "users":          ["password_hash", "token_version"],
    "capture_agents": ["token_hash", "pair_code"],
    "orgs":           ["archive_link_code", "scan_link_code", "cbct_link_code", "vault_link_code", "tg_biz_code"],
    "tg_link_codes":  ["code"]
  }';
begin
  for t in select jsonb_object_keys(hide) loop
    if to_regclass('public.' || t) is null then continue; end if;
    execute format('revoke select on public.%I from tishduxtir_mcp', t);
    select string_agg(quote_ident(column_name), ', ' order by ordinal_position) into cols
      from information_schema.columns
     where table_schema = 'public' and table_name = t
       and not (column_name = any (select jsonb_array_elements_text(hide -> t)));
    if cols is not null then
      execute format('grant select (%s) on public.%I to tishduxtir_mcp', cols, t);
    end if;
  end loop;
end $$;
