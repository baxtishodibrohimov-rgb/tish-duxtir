# Rasm agenti — rentgen va foto avtomatik bemor kartasiga

Handy datchigi bilan olingan rentgen va Canon fotoapparatda olingan rasmlar kompyuterdagi **Tish Duxtir agenti**
orqali o'zi Tish Duxtir dasturiga, bemorning **Hujjatlar** bo'limiga tushadi.

## Qanday ishlaydi

1. Dasturda bemor kartasini ochasiz → **«Rasm olish»** tugmasini bosasiz. Ekran tepasida yashil yozuv chiqadi:
   «Rasm olinmoqda: Bemor ismi».
2. Rentgen olasiz (Handy) va foto olasiz (Canon). Har bir rasm bir necha soniyada bemor kartasiga tushadi.
   Yashil yozuvda nechta rentgen va foto tushgani ko'rinib turadi.
3. Ish tugagach **«Tugatish»** ni bosasiz.

- Boshqa bemorda «Rasm olish» bosilsa — oldingisi o'zi yopiladi. 1 soat rasm kelmasa ham o'zi yopiladi.
- Rasm **olingan vaqti** bo'yicha bog'lanadi: Wi-Fi uzilib, foto 10 daqiqa kechikib kelsa ham to'g'ri bemorga tushadi.
- «Rasm olish» bosilmagan bo'lsa — rasm yo'qolmaydi, **Kelgan rasmlar** ro'yxatiga tushadi (tepada sariq yozuv chiqadi).
  U yerda rasmlar vaqt bo'yicha guruhlangan va o'sha vaqtda jadvalda qabulda bo'lgan bemor taklif qilinadi — bir bosishda biriktiriladi.
- Rasmlar boshqa fayllar kabi har kecha Telegram arxiv kanaliga ketadi.

## 1. Agentni o'rnatish (har bir kompyuterga bir marta)

1. Dasturda **Sozlamalar → Rasm agenti** → nom yozing (masalan «Rentgen noutbuki»), filialni tanlang → **Agent qo'shish**.
   6 xonali kod chiqadi (1 kun amal qiladi).
2. Shu sahifadagi **«Agentni yuklab olish»** tugmasi bilan `TishDuxtirAgent.exe` ni yuklab oling va ishga tushiring.
   - Windows «Windows protected your PC / Система Windows защитила ваш компьютер» desa:
     **Подробнее (More info) → Выполнить в любом случае (Run anyway)**. Bu bir marta so'raladi.
3. Brauzerda agent oynasi ochiladi (`http://127.0.0.1:47321`). Kodni kiriting → **Ulash**.
4. **Kuzatiladigan papkalar**:
   - **Rentgen** — Handy dasturi rasm saqlaydigan papka (pastda qanday topish yozilgan).
   - **Foto** — Canon Image Transfer Utility 2 rasm tushiradigan papka (odatda `Rasmlar (Pictures)` ichida).
   - **«Tanlash…»** tugmasi papka tanlash oynasini ochadi (yoki yo'lni qo'lda yozing).
   - Papka qo'shilgandan **keyin** tushgan rasmlargina yuboriladi — eski arxiv yuborilmaydi.
5. **SD kartadan avtomatik olish** belgisini qo'ying (Wi-Fi bo'lmagan payt uchun).

Agent o'zini `%LOCALAPPDATA%\TishDuxtir` papkasiga o'rnatadi, ish stolida **«Tish Duxtir agenti»** yorlig'i paydo bo'ladi
va Windows yonganda o'zi ishga tushadi. Ekranning pastki o'ng burchagida ko'k tish belgisi turadi
(ko'k — aloqa bor, jigarrang — internet yo'q). Belgini bossangiz agent oynasi ochiladi.

**Yangilash:** yangi `TishDuxtirAgent.exe` ni yuklab olib ishga tushirish kifoya — eskisi o'zi almashtiriladi, sozlamalar saqlanadi.

## 2. Handy papkasini topish

1. Handy dasturida bitta sinov rentgen oling va saqlang.
2. Handy sozlamalarida (Settings / Настройки / Options) «Image path», «Save path», «Data path» kabi joyni qidiring.
3. Topilmasa: Windows Explorer'da `C:\` ni oching, qidiruvga `*.bmp` yoki `*.jpg` yozing, «Изменено: сегодня» (bugun o'zgargan) bo'yicha saralang —
   hozirgina olingan rentgen faylining papkasi kerak. Yuqoriroq papkani tanlasangiz ham bo'ladi (ichki papkalar ham kuzatiladi).
4. Agent JPG, PNG, BMP, TIFF va DICOM fayllarni oladi (BMP/TIFF sifati yo'qolmasdan PNG ga aylantiriladi).
   Agent oynasidagi **Oxirgi fayllar** ro'yxatida rentgen paydo bo'lishi kerak.

**HandyDentist (klinikadagi kompyuter):** papka — `D:\HandyDentist\Images` (Rentgen). Handy har rentgenni `.jpg` va `.dcm`
qilib saqlaydi — agent faqat `.jpg` ni yuboradi. `.dcm` ichidagi Handy'dagi bemor ismi «Kelgan rasmlar»da
«Handy'da: …» deb ko'rsatiladi (faqat yordam uchun — bemor baribir «Rasm olish» bilan aniqlanadi).

## 3. Canon'ni Wi-Fi orqali kompyuterga ulash (6D Mark II va 250D)

1. Kompyuterga Canon saytidan **Image Transfer Utility 2** ni o'rnating (bepul).
2. Kamera va kompyuter **bitta Wi-Fi tarmog'ida** bo'lishi kerak.
3. Kamerada: **Menyu → Wireless settings (Беспроводная связь) → Wi-Fi function → kompyuter belgisi** →
   Wi-Fi tarmog'ini tanlang. Image Transfer Utility 2 da **Pairing (Сопряжение)** → kamerani tanlang.
4. Kamerada **Auto send images to computer (Автоотправка на компьютер)** → **Enable (Вкл)**.
5. Image Transfer Utility 2 / EOS Utility sozlamalarida rasmlar tushadigan papkani ko'ring — shu papkani agentga **Foto** qilib qo'shing.
   Foto papkalaridan faqat **JPG** olinadi; `Screenshots`, `Снимки экрана`, `Camera Roll`, `Saved Pictures` papkalari o'tkazib yuboriladi.
   Kun oxirida yuklansa ham rasm olingan vaqti (EXIF) bo'yicha to'g'ri bemorga tushadi — kun davomida «Rasm olish» ni bosib boring.
6. Kamerada rasm formati: **JPEG** yoki **RAW+JPEG** (RAW fayllar yuborilmaydi — juda katta).
7. **Kamera soati to'g'ri bo'lsin** (Menyu → Date/Time/Zone, Toshkent vaqti) — rasm olingan vaqt bo'yicha bemorga bog'lanadi.

Menyu nomlari kamera tiliga qarab biroz farq qilishi mumkin.

### Svet o'chganda

- **Telefon interneti:** telefonda «Режим модема / Точка доступа» ni yoqing, **noutbuk ham, kamera ham** shu telefonga ulansin.
  Kameraga telefon tarmog'ini bir marta qo'shib qo'ying (kamera bir nechta tarmoqni eslab qoladi). Rasmlar odatdagidek tushadi.
- **Wi-Fi umuman yo'q:** rasmlar kameraning SD kartasida qoladi. Kartani noutbukka qo'ying — agent yangi rasmlarni o'zi oladi.
- **Internet yo'q:** rasmlar agentda navbatda turadi va internet qaytgach o'zi yuboriladi.
  Agent oynasida bemorni bugungi jadvaldan yoki qidiruvdan tanlab **«Rasm olish»** ni shu yerdan bosish mumkin
  (bemorlar ro'yxati internet bor paytda saqlab qo'yiladi). Ro'yxatda yo'q bemor uchun ismini yozib boshlang —
  rasmlar «Kelgan rasmlar»ga shu ism bilan tushadi.
- Tavsiya: router va optika qutisiga **mini UPS** — svet o'chganda ham Wi-Fi va internet ishlaydi.

## Muammo bo'lsa

| Belgi | Sabab va yechim |
|---|---|
| Agent oynasida «Internet yo'q» | Rasmlar navbatda saqlanadi. Internet qaytgach o'zi yuboriladi. |
| «Qayta ulash kerak» | Agent dasturda o'chirilgan. Sozlamalar → Rasm agenti → «Qayta ulash kodi», agentda «Uzish» → yangi kod. |
| Rentgen «Oxirgi fayllar»da chiqmayapti | Papka noto'g'ri. Handy papkasini qayta toping (2-bo'lim). |
| Foto noto'g'ri bemorga tushdi | Kamera soatini tekshiring. Rasmni bemor kartasidan o'chirib, kerakli bemorga qo'lda yuklang. |
| Rasm «Kelgan rasmlar»ga tushdi | «Rasm olish» bosilmagan. Kelgan rasmlar sahifasida biriktiring. |

Agent ma'lumotlari: `%APPDATA%\TishDuxtir` (sozlamalar, navbat). Agent faqat shu kompyuterdan ochiladi.
