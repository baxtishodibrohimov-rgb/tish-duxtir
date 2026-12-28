-- Claude jurnali: keyingi chaqirish sanasi (recall) ham yoziladi va bekor qilinadi.
alter table mcp_patient_log drop constraint if exists mcp_patient_log_kind_check;
alter table mcp_patient_log add constraint mcp_patient_log_kind_check check (kind in ('status', 'history', 'recall'));
alter table mcp_patient_log add column if not exists old_recall_on date;
alter table mcp_patient_log add column if not exists new_recall_on date;
alter table mcp_patient_log add column if not exists old_recall_set_at timestamptz;
