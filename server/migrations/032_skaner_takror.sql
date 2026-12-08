-- Skaner fayli takrorini aniqlash: bir xil ZIP (sha256) qayta kelsa yuborilmaydi.
alter table capture_scans add column if not exists sha256 text;
create index if not exists capture_scans_sha on capture_scans (org_id, sha256);
