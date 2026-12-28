-- Claude jurnali: jadvalga yozilgan qabul (visit). visit_snap — yozilgan paytdagi holati: o'zgargan bo'lsa bekor qilinmaydi.
alter table mcp_patient_log drop constraint if exists mcp_patient_log_kind_check;
alter table mcp_patient_log add constraint mcp_patient_log_kind_check check (kind in ('status', 'history', 'recall', 'visit'));
alter table mcp_patient_log add column if not exists visit_id uuid references visits(id) on delete set null;
alter table mcp_patient_log add column if not exists visit_snap jsonb;
create index if not exists mcp_patient_log_visit on mcp_patient_log (visit_id) where visit_id is not null;
