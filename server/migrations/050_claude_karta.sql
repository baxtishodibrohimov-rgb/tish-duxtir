-- Claude jurnali: bemor kartasini tahrirlash (edit) va yangi karta ochish (create). Faqat o'zgargan maydonlar yoziladi.
alter table mcp_patient_log drop constraint if exists mcp_patient_log_kind_check;
alter table mcp_patient_log add constraint mcp_patient_log_kind_check check (kind in ('status', 'history', 'recall', 'visit', 'edit', 'create'));
alter table mcp_patient_log add column if not exists old_vals jsonb;
alter table mcp_patient_log add column if not exists new_vals jsonb;
