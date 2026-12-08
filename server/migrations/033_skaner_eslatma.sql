-- 1) Eski skanlar (agent kuzatuvidan oldingilar) faqat kanalga boradi — xodimlarga 259 ta fayl ketma-ket yuborilmaydi.
alter table capture_scans add column if not exists old boolean not null default false;
-- 2) Eksport qilinmagan skan haqida eslatma (agent: POST /api/agent/scan-note). Bir ish (order) uchun bir marta.
create table if not exists capture_scan_notes (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references orgs(id) on delete cascade,
  agent_id    uuid references capture_agents(id) on delete set null,
  order_no    text not null,
  label       text,
  scanned_at  timestamptz,
  sent_to     int not null default 0,
  created_at  timestamptz not null default now(),
  unique (org_id, order_no)
);
