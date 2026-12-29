# Tish Duxtir

Stomatologiya klinikalari tarmog'i uchun dastur: jadval, bemorlar, davolash rejalari, kassa, ombor (FIFO), hisobotlar. Bir nechta filial bilan ishlaydi; bemorlar barcha filiallar uchun umumiy.

## Tuzilishi

| Papka | Nima |
|---|---|
| `web/` | Interfeys: React + TypeScript + Tailwind (Vite) |
| `server/` | API: Node.js + Fastify + PostgreSQL |
| `server/migrations/` | Baza sxemasi. Server ishga tushganda avtomatik qo'llanadi |
| `server/tests/` | Ombor mantiqi sinovlari (FIFO, storno, ruxsatlar) |
| `deploy/` | Docker Compose, Caddy (HTTPS), kunlik zaxira nusxa |

Muhim qoidalar bazaning o'zida tekshiriladi:
- ombor qoldig'i faqat o'tkazilgan nakladnoylardan hisoblanadi;
- o'tkazilgan nakladnoyni o'chirib yoki tahrirlab bo'lmaydi, u storno bilan tuzatiladi;
- har bir amalda xodimning ruxsati va filiali tekshiriladi.

---

## Serverga o'rnatish (Contabo, Ubuntu)

### 1. Tayyorgarlik

Domeningizning DNS A yozuvini server IP manziliga yo'naltiring (masalan `tishduxtir.uz` → `123.45.67.89`).

Serverga SSH orqali kiring va Docker'ni o'rnating:

```bash
curl -fsSL https://get.docker.com | sh
```

Faqat kerakli portlarni oching:

```bash
ufw allow OpenSSH && ufw allow 80 && ufw allow 443 && ufw --force enable
```

### 2. Dasturni yuklab olish

Repozitoriy yopiq (private) bo'lsa, GitHub sizdan login so'raydi: parol o'rniga GitHub'da yaratilgan token (Settings → Developer settings → Personal access tokens) kiritiladi.

```bash
git clone -b claude/compassionate-fermi-ofdblr https://github.com/baxtishodibrohimov-rgb/tish-duxtir.git /opt/tish-duxtir
```

```bash
cd /opt/tish-duxtir/deploy && cp .env.example .env
```

`.env` faylini oching (`nano .env`) va to'ldiring:
- `DOMAIN` — domeningiz;
- `DB_PASSWORD` va `JWT_SECRET` — har biri uchun alohida `openssl rand -hex 32` buyrug'i natijasini qo'ying.

### 3. Ishga tushirish

```bash
docker compose up -d --build
```

Birinchi marta 3–5 daqiqa davom etadi. Caddy HTTPS sertifikatini o'zi oladi.

### Serverda Nginx bo'lsa

Boshqa saytlar uchun Nginx 80/443 portlarni egallagan bo'lsa, Caddy faqat ichki portda ishlaydi, HTTPS'ni esa Nginx beradi.

1. `.env` da: `DOMAIN=:80`, `HTTP_BIND=127.0.0.1:8090`, `HTTPS_BIND=127.0.0.1:8453`.
2. `deploy/nginx-tishduxtir.conf` ni `/etc/nginx/sites-available/tishduxtir` ga nusxa oling, `server_name` ni tekshiring, `sites-enabled` ga ulang va `nginx -t && systemctl reload nginx`.
3. HTTPS: `certbot --nginx -d yangi.tishduxtir.com`.

### Dasturni yangilash tugmasi (terminalsiz)

**Sozlamalar → Dasturni yangilash** bo'limini faqat ega ko'radi. U yerda yangi o'zgarishlar ro'yxati va **«Yangilash»** tugmasi turadi. Tugma bosilganda sayt serverga so'rov qoldiradi. Serverdagi `deploy/autoupdate.sh` skripti cron orqali har daqiqada ishga tushadi va shu so'rovni bajaradi: `git pull`, `docker compose up -d --build`, so'ng sayt ishlayotganini tekshiradi. Saytning o'zi Docker'ga kira olmaydi.

Bir martalik sozlash (root):

```bash
cd /opt/tish-duxtir/deploy && docker compose up -d --build --force-recreate api web
(crontab -l 2>/dev/null | grep -v autoupdate.sh; echo "* * * * * /bin/sh /opt/tish-duxtir/deploy/autoupdate.sh >/dev/null 2>&1") | crontab -
```

Holat va jurnal `deploy/update/` papkasida saqlanadi.

### Claude MCP

Bazadan faqat o'qiydi. Yozish amallari yettita (API orqali, jurnal bilan): `qabul_yozish`, `yangi_bemor`, `bemor_kartasini_tahrirlash`, `bemor_statusini_ozgartirish`, `bemor_chaqirish_sanasi` va `bemor_tarixiga_yozish` (bekor qilish: Bemorlar → «Claude yozuvlari»), hamda `mahsulot_rasmini_qoyish`: ombordagi tovarga rasm qo'yadi (API orqali, havoladan yoki fayldan; almashtirilgan eski rasm saqlanadi). Ko'rish, qaytarish va olib tashlash: Ombor → ⚙ → Tovarlar → «Claude qo'ygan rasmlar».

Claude (claude.ai) klinika bazasidan o'qib, hisob-kitob qilib javob berishi uchun alohida servis. Bazaga faqat SELECT huquqi bor `tishduxtir_mcp` foydalanuvchisi bilan ulanadi. Har so'rovga 5 soniya va 500 qator chegarasi qo'yilgan. Maxfiy ustunlar (parol xeshlari, agent kalitlari, ulash kodlari) ko'rinmaydi.

1. DNS: `mcp.DOMAIN` uchun A yozuvini server IP manziliga yo'naltiring.
2. `.env` ga ikkita tasodifiy qiymat qo'shing (ekranga chiqarilmaydi):
   ```bash
   echo "MCP_KEY=$(openssl rand -hex 32)" >> .env
   echo "MCP_DB_PASSWORD=$(openssl rand -hex 32)" >> .env
   ```
   `COMPOSE_PROFILES` qatoriga `mcp` qo'shing, masalan `COMPOSE_PROFILES=tgapi,mcp`.
3. `docker compose up -d --build --force-recreate api mcp`. API foydalanuvchi parolini o'rnatadi, `mcp` servisi esa `127.0.0.1:8091` da ishlaydi.
4. Nginx: `deploy/nginx-mcp.conf`. Uni aaPanel'da yangi sayt sifatida qo'shing: 127.0.0.1:8091 ga teskari proksi, SSL va o'chirilgan kirish jurnali bilan.
5. Ulagich manzili: `https://mcp.DOMAIN/mcp/<MCP_KEY>`. Kalitni ko'rish uchun: `grep MCP_KEY .env`. Kalitni hech kimga bermang. Almashtirish uchun `.env` da yangisini yozing va `docker compose up -d mcp` ni ishga tushiring.

Toollar: `klinika_royxatlari`, `bemor_qidirish`, `bemor_kartasi`, `qabullar`, `moliya_hisoboti`, `lab_buyurtmalar`, `baza_sxemasi`, `sql_sorov`.

### 4. Tashkilot, filiallar va egasini yaratish

```bash
docker compose run --rm api node dist/cli.js setup --org "Tish Duxtir" --branches "Chilonzor,Yunusobod,Sergeli" --name "Ism Familiya" --login sizning@email.uz
```

Parol terminalda so'raladi. Shundan keyin `https://DOMAIN` manzilida tizimga kiring va **Sozlamalar** bo'limida:
- kabinetlarni qo'shing;
- xodimlarni qo'shib, filiallarga biriktiring;
- Praysni to'ldiring.

### Yangilash

```bash
cd /opt/tish-duxtir && git pull && cd deploy && docker compose up -d --build
```

Yangi migratsiyalar server ishga tushganda avtomatik qo'llanadi.

### Zaxira nusxa

Har kuni soat 03:00 da `deploy/backups/` papkasiga ikkita fayl yoziladi: baza nusxasi (`db_*.dump`) va bemor fayllari (`files_*.tar.gz`). Oxirgi 14 kunlik nusxa saqlanadi.

**Muhim:** bu papkani vaqti-vaqti bilan boshqa joyga ham ko'chiring (kompyuteringizga yoki bulutga). Server buzilsa, faqat serverdagi nusxa yordam bermaydi.

Nusxadan tiklash:

```bash
docker compose exec -T db pg_restore -U tishduxtir -d tishduxtir --clean --if-exists < backups/db_2026-11-16_0300.dump
```

### Parolni tiklash

```bash
docker compose run --rm api node dist/cli.js reset-password --login sizning@email.uz
```

---

## Eski (Lovable) bazadan ma'lumot ko'chirish

1. Supabase / Lovable Cloud jadval muharriridan quyidagi jadvallarni CSV qilib yuklab oling: `patients`, `patient_visits`, `price_categories`, `price_items`, `acts`, `payments`, `treatment_records`.
2. Fayllarni serverga, masalan `/root/export/` papkasiga ko'chiring. Nomlari: `patients.csv`, `acts.csv` va hokazo.
3. Har bir eski klinika (filial) uchun alohida ishga tushiring:

```bash
docker compose run --rm -v /root/export:/import api node dist/import.js --dir /import --branch "Chilonzor"
```

Import haqida bilish kerak:
- eski `id`lar saqlanadi, shuning uchun bemor, tashrif, akt va to'lov orasidagi bog'lanishlar buzilmaydi;
- qayta ishga tushirsangiz, allaqachon ko'chirilgan yozuvlar o'tkazib yuboriladi;
- xodimlar yangi tizimda qaytadan qo'shiladi, eski yozuvlardagi shifokor bog'lanishi ko'chirilmaydi;
- eski ombor qoldiqlari ham ko'chirilmaydi: ularni bitta kirim nakladnoyi bilan kiriting.

---

## Dasturchilar uchun

Mahalliy ishga tushirish uchun PostgreSQL 16 kerak:

```bash
npm install
```

```bash
createdb tishduxtir && SETUP_PASSWORD=Sinov12345 npm run build -w server && node server/dist/cli.js setup --org Test --branches "A,B" --name Admin --login admin@test.uz
```

Ikki terminalda:

```bash
npm run dev:server
```

```bash
npm run dev:web
```

Brauzerda http://localhost:5173 manzilini oching.

Ombor mantiqi sinovlari:

```bash
PGHOST=localhost PGUSER=postgres npm run test:db
```
