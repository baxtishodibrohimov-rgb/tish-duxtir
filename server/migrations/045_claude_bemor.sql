-- Claude (MCP) bemor kartasiga yozganlari jurnali: status o'zgarishi (status) va davolash tarixidagi yozuv (history).
create table if not exists mcp_patient_log (
  id             uuid primary key default gen_random_uuid(),
  org_id         uuid not null references orgs(id) on delete cascade,
  patient_id     uuid not null references patients(id) on delete cascade,
  kind           text not null check (kind in ('status', 'history')),
  summary        text not null,          -- odam o'qiydigan matn
  old_status_ids uuid[],
  new_status_ids uuid[],
  old_reminder_since timestamptz,
  record_id      uuid references treatment_records(id) on delete set null,
  record_title   text,
  record_text    text,
  who            text not null,
  created_at     timestamptz not null default now(),
  reverted_at    timestamptz,
  reverted_by    uuid references users(id) on delete set null
);
create index if not exists mcp_patient_log_org on mcp_patient_log (org_id, created_at desc);
create index if not exists mcp_patient_log_record on mcp_patient_log (record_id) where record_id is not null;
