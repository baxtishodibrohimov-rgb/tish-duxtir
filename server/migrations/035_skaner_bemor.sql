-- Skaner fayli ismi bo'yicha topilgan bemor (bitta aniq mos kelsa). Izohga karta raqami, telefon va #heshteg qo'shiladi.
alter table capture_scans add column if not exists patient_id uuid references patients(id) on delete set null;
