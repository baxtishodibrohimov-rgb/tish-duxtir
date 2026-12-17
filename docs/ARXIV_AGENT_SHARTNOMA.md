# Katta fayllar arxivi — agent ↔ server shartnomasi

Rasm agenti kurs videolari va bemor papkalarini (ZIP) Tish Duxtir serveriga **bo'laklab** yuklaydi.
Server ularni **agent yuborgan tartibda** bot orqali alohida **arxiv kanaliga** joylaydi.

## Umumiy qoidalar

- Manzil: `https://tishduxtir.com`
- Har bir so'rovda:
  - `Authorization: Bearer <agent kaliti>`
  - `X-Agent-Version: <versiya>`
- JSON so'rovlarda `Content-Type: application/json`. Bo'lak yuborishda `Content-Type: application/octet-stream`.
- **Bitta fayl ≤ `archive_max_bytes`.** Hozir bu 2 097 152 000 bayt (2000 MiB).
  - Kattaroq videoni agent o'zi `-c copy` bilan **≤ 1900 MiB** bo'laklarga bo'ladi. Qayta kodlanmaydi.
  - Har bir bo'lak alohida fayl sifatida yuboriladi (`kind: "video"`), ketma-ket: 1-qism, 2-qism…
  - Qism raqami va vaqt oralig'ini izohga **agentning o'zi** qo'shadi, masalan:
    `🧩 1/2-qism · 00:00:00–00:16:27 (to'liq video 00:20:06)`.
  - Server videoni bo'lmaydi va qayta kodlamaydi. ffmpeg faqat davomiylik va kichik rasm (ko'rinish) olish uchun ishlatiladi.
- **Video kanalda pleerda ochilishi uchun:** `.mp4`, `.m4v` yoki `.mov`, `kind: "video"`. Kodek H.264/AAC bo'lishi va `moov` boshda turishi (faststart) kerak.
  - Boshqa formatlar (`.avi`, `.mkv`, `.wmv`) **hujjat** sifatida joylanadi.
  - Bo'lishda `-movflags +faststart` ishlating.
- **Izoh:** server izohni o'zgartirmaydi. Bot chegarasi **1024 belgi**, ortig'i kesiladi. Sarlavha (note) matni 4096 belgigacha.
- **Tartib:** server navbatni `complete` va `note` chaqirilgan vaqt bo'yicha tuzadi (FIFO). Shuning uchun:
  - bo'lim sarlavhasi (`note`) o'z videolaridan **oldin** yuborilsin;
  - fayllar **bittadan, ketma-ket** yuklansin: birining `complete` i tugagach keyingisining `init` i.
- **Fayl turlari:** `.exe` fayllar hech qachon yuborilmaydi.

## 0. Holat — `GET /api/agent/status`

Bu endpoint oldindan bor, arxiv uchun yangi maydonlar qo'shildi:

```json
{
  "archive_ready": true,
  "archive_chunk_mb": 32,
  "archive_max_bytes": 2097152000
}
```

`archive_ready: false` bo'lsa, arxiv kanali ulanmagan. Agent kutadi va 5 daqiqada bir qayta tekshiradi.

## a) Yuklashni boshlash — `POST /api/agent/archive/init`

**So'rov:**
```json
{
  "sha256": "64 ta hex belgi (butun fayl)",
  "size": 1234567890,
  "name": "1. Введение.mp4",
  "kind": "video",
  "collection": "Shishkin darslari",
  "section": "Блок 3",
  "index": 1,
  "total": 5,
  "caption": "📚 Shishkin darslari\n📂 Блок 3 · Биомеханика перемещения зубов — 1/5\n🎬 1. Введение.mp4"
}
```

- `kind`: `"video"` yoki `"file"`.
- `collection`, `section`, `index`, `total` — ixtiyoriy. Ular Sozlamalardagi ro'yxatda ko'rinadi.

**Javoblar:**

| Holat | Javob | Agent nima qiladi |
|---|---|---|
| Yangi | `{"upload_id":"<uuid>","chunk_size":33554432,"received":0}` | 0 dan bo'laklab yuboradi |
| Avval boshlangan, tugallanmagan (shu `sha256` va `size`) | `{"upload_id":"<o'sha>","chunk_size":…,"received":N}` | N dan davom etadi |
| Allaqachon qabul qilingan | `{"done":true,"duplicate":true,"upload_id":"…","status":"queued"\|"posted"}` | Yuklamaydi, `GET` bilan `posted` ni kutadi |

- `chunk_size` — tavsiya etilgan bo'lak hajmi (32 MiB). Bitta PUT ko'pi bilan **128 MiB** bo'lishi mumkin.
- `upload_id` ni agent diskka saqlaydi. Uzilishdan keyin `GET` yoki shu `init` bilan davom etadi.

## b) Bo'lak — `PUT /api/agent/archive/{upload_id}?offset=X`

- `Content-Type: application/octet-stream`
- Tanasi: fayldagi `X` baytdan boshlanadigan xom baytlar.
- `X` serverdagi `received` ga **teng** bo'lishi shart.

Muvaffaqiyatli javob: `{"received": X + len}`

Xato javoblari:

| Kod | Javob | Agent nima qiladi |
|---|---|---|
| 409 | `{"code":"offset_mismatch","received":N}` | N dan davom etadi |
| 409 | `{"code":"busy","received":N}` | Shu fayl uchun boshqa bo'lak hali yozilyapti: 5 soniya kutib, `GET` dan keyin davom etadi |
| 409 | `{"code":"expired"}` | `init` ni qaytadan qiladi |
| 409 | `{"code":"not_uploading","status":"queued"\|"posted"}` | Fayl to'liq qabul qilingan, `GET` ga o'tadi |
| 413 | `{"code":"chunk_too_large","received":N}` | Bo'lak juda katta yoki fayl qoldig'idan oshib ketgan, kichikroq yuboradi |
| 5xx / tarmoq uzilishi | — | Kutib, `GET` dan `received` ni oladi va davom etadi |

Uzilgan bo'lak hisobga olinmaydi: `received` o'zgarmaydi.

## c) Yakunlash — `POST /api/agent/archive/{upload_id}/complete`

Server butun fayl `sha256` ini tekshiradi va faylni navbatga qo'yadi. 2 GB uchun bu taxminan 10–20 soniya oladi.

| Kod | Javob | Agent nima qiladi |
|---|---|---|
| 200 | `{"queued":true,"id":"<upload_id>"}` | Keyingi faylga o'tadi |
| 409 | `{"code":"incomplete","received":N}` | Hali to'liq yuklanmagan, N dan davom etadi |
| 400 | `{"code":"hash_mismatch","received":0}` | Fayl buzilgan, server uni tozaladi: 0 dan qayta yuklaydi |
| 409 | `{"code":"failed"}` | Kanalga joylab bo'lmagan, Sozlamalarda «Qayta urinish» kerak |
| 409 | `{"code":"expired"}` | `init` ni qaytadan qiladi |

## d) Holat — `GET /api/agent/archive/{upload_id}`

```json
{
  "status": "uploading",
  "received": 1048576,
  "size": 1234567890,
  "message_ids": [],
  "error": null,
  "queue_position": null
}
```

- `status` qiymatlari: `uploading`, `queued`, `posted`, `failed`.
- `message_ids` — kanaldagi xabar raqamlari, `posted` bo'lganda to'ladi.
- `queue_position` — faqat `queued` holatida: navbatda nechta fayl oldinda turibdi.
- `409 {"code":"expired"}` — `init` ni qaytadan qiladi.
- Mahalliy faylni o'chirishni **faqat `"posted"` dan keyin** va foydalanuvchi tasdiqlagach taklif qiling.
- `"failed"` holatida `error` da sabab yoziladi. Klinika Sozlamalarda «Qayta urinish» ni bosadi, agent faylni qayta yubormaydi.

## e) Bo'lim sarlavhasi — `POST /api/agent/archive/note`

**So'rov:**
```json
{
  "collection": "Shishkin darslari",
  "section": "Блок 3",
  "text": "📚 Shishkin darslari — Блок 3: Биомеханика перемещения зубов (5 ta video)"
}
```

**Javob:** `{"queued":true,"id":"<uuid>"}`

- Aynan shu matn qayta yuborilsa: `{"queued":true,"id":"…","duplicate":true}`. Ikkinchi marta joylanmaydi, shuning uchun uzilishdan keyin qayta yuborish xavfsiz.
- Sarlavha navbatda o'z o'rnida turadi. Server uni o'zidan oldingi fayllar kanalga joylangach joylaydi.

## Xato kodlari (hamma endpointlar uchun)

| Javob | Ma'nosi | Agent nima qiladi |
|---|---|---|
| `401` | Agent o'chirilgan yoki kaliti noto'g'ri | To'xtaydi, foydalanuvchiga «qayta ulang» deb ko'rsatadi |
| `400 {"code":"not_configured"}` | Arxiv kanali ulanmagan | Kutadi, 5 daqiqada bir `status` ni tekshiradi |
| `400 {"code":"too_large","max_bytes":N}` | Fayl N dan katta | Videoni bo'laklarga bo'ladi. ZIP bo'lsa foydalanuvchiga ko'rsatadi |
| `400` (boshqa, `code` siz) | So'rov maydonlari noto'g'ri | Faylni o'tkazib yuboradi va logga yozadi |
| `409` | Yuqoridagi jadvallarga qarang | — |
| `507 {"code":"no_space","retry_after":300}` | Serverda vaqtinchalik joy tugagan: navbatdagilar kanalga joylanmoqda | `retry_after` soniya kutadi |
| `5xx` / tarmoq | — | Oshib boruvchi kutish bilan qayta urinadi: 5 s → 15 s → 1 min → 5 min (eng ko'pi) |

## Server tomoni (ma'lumot uchun)

- Navbat qat'iy FIFO: bir vaqtda bittadan, tartib buzilmaydi.
- **Kanalga joylash:**
  - `video` + `.mp4/.m4v/.mov` → `sendVideo` (`supports_streaming`, davomiylik, o'lcham, kichik rasm — ffmpeg orqali);
  - qolganlari → `sendDocument`.
- **Xatolar:**
  - Telegram 429 bo'lsa, server ko'rsatilgan vaqtcha kutadi.
  - Boshqa xatoda kutish oshib boradi, 8 urinishdan keyin holat `failed` bo'ladi.
- **Joy:**
  - Joylangan fayl serverdan darhol o'chiriladi.
  - 48 soat harakatsiz qolgan yuklash o'chiriladi va `expired` bo'ladi.
  - Vaqtinchalik fayllar uchun 40 GB ajratilgan (`VAULT_TEMP_GB`), diskda doim 5 GB bo'sh qoladi.

## Tavsiya etilgan agent oqimi

1. `status` → `archive_ready` bo'lmasa, kutadi.
2. Papkalar tabiiy tartibda: Блок 1, 2 … 10. Har bir bo'lim uchun:
   1. `note` — bo'lim sarlavhasi.
   2. Har bir fayl uchun:
      1. sha256 ni hisoblaydi;
      2. `init`;
      3. `received` dan boshlab 32 MiB lik PUT'lar;
      4. `complete`;
      5. holatni diskdagi navbatga yozadi.
3. Fon rejimida `GET` bilan `posted` ni kuzatadi va «kanalda» deb belgilaydi.
4. Avval **bitta sinov videosi** yuboriladi. Kanalda tekshirilgach, qolgani boshlanadi.
