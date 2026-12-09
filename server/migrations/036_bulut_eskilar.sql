-- Shu paytgacha kelgan biriktirilmagan skaner va 3D rentgenlar bulutchada turmaydi (eski deb belgilanadi).
-- Ular Bemorlar → Skaner / 3D rentgen ro'yxatida qoladi; bulutga faqat bundan keyin kelganlari chiqadi.
update capture_scans set old = true where patient_id is null and not old;

-- «Eksport qilinmagan» eslatmalari ham: eskilari ko'rsatilmaydi.
alter table capture_scan_notes add column if not exists old boolean not null default false;
update capture_scan_notes set old = true;
