-- Claude tovar rasmini almashtirganda eskisi serverda qoladi: old_path — qaytarish uchun, reverted_at — qaytarilgan vaqt.
alter table product_image_log add column if not exists old_path text;
alter table product_image_log add column if not exists old_mime text;
alter table product_image_log add column if not exists reverted_at timestamptz;
alter table product_image_log add column if not exists reverted_by uuid references users(id);
