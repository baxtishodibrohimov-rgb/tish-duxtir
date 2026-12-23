-- =====================================================================
-- Qurilmalar va egaga ko'rinadigan parol.
--   * user_sessions — kim qaysi qurilmadan kirgan: rusumi, brauzer, IP, birinchi va oxirgi faollik; bittalab chiqarib yuborish.
--     id — sessiya tokenining xeshidan (tokenning o'zi saqlanmaydi).
--   * users.password_enc — xodim parolining shifrlangan nusxasi (AES-256-GCM, kalit bazada emas, serverdagi .env dan).
--     Faqat klinika egasi o'z parolini tasdiqlab ko'radi. Egasining o'z paroli saqlanmaydi.
-- =====================================================================
alter table users add column if not exists password_enc text;

create table if not exists user_sessions (
  id             uuid primary key,
  user_id        uuid not null references users(id) on delete cascade,
  token_version  int  not null,
  ip             text,
  user_agent     text,
  model          text,                       -- brauzer aytgan rusum (Android) yoki "iPad"
  created_at     timestamptz not null default now(),
  last_seen_at   timestamptz not null default now(),
  revoked_at     timestamptz,
  unlocked_until timestamptz                 -- egasi parollarni ko'rish uchun tasdiqlagan muddat
);
create index if not exists user_sessions_user on user_sessions (user_id, last_seen_at desc);
