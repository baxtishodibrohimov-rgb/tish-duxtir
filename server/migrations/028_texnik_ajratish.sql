-- =====================================================================
-- Texnik puli: bemor to'lagan puldan texnik ulushi "ajratiladi" — asosiy kassadan "Texnik puli" kassasiga o'tkaziladi
--   (transfer, counterparty_id = texnik), keyin to'planib texnikka "jo'natiladi" (shu kassadan expense).
--   Qarz = texnik narxi (barcha buyurtmalar) + qo'lda ochilgan hisoblar − berilgan.
-- =====================================================================
alter table cashboxes add column if not exists purpose text check (purpose in ('tech_fund'));
create unique index if not exists cashboxes_tech_fund on cashboxes (branch_id) where purpose = 'tech_fund';
