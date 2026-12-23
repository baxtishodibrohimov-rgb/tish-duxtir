#!/bin/bash
# Maxfiy kalitlarni almashtirish: DB_PASSWORD, JWT_SECRET, MCP_KEY, MCP_DB_PASSWORD, TELEGRAM_WEBHOOK_SECRET
# va (ixtiyoriy) TELEGRAM_BOT_TOKEN. Serverda, klinika yopiq paytda:  bash rotate-keys.sh
#   * Yangi kalitlarni skript o'zi yaratadi va ekranga chiqarmaydi (oxirida faqat Claude ulagichi manzili so'rab ko'rsatiladi).
#   * Avval baza nusxasi olinadi; biror qadam o'xshamasa — eski kalitlarga o'zi qaytadi.
#   * Hamma xodim dasturga qaytadan kiradi (JWT_SECRET almashgani uchun).
set -u
umask 077
D=$(cd "$(dirname "$0")" && pwd); cd "$D" || exit 1
ENVF="$D/.env"
stop() { echo; echo "✗ $*"; exit 1; }
[ -f "$ENVF" ] || stop ".env topilmadi ($D)"
command -v openssl >/dev/null || stop "openssl yo'q"
docker compose ps --status running -q api 2>/dev/null | grep -q . || stop "Dastur (api) ishlamayapti — avval uni tuzatish kerak"

# «Dasturni yangilash» bilan bir vaqtda ishlamasin.
mkdir -p "$D/update"; exec 9>"$D/update/.lock"
flock -w 600 9 || stop "Hozir yangilash ketyapti — tugagach qayta urinib ko'ring"

get() { grep "^$1=" "$ENVF" | tail -1 | cut -d= -f2- | sed -e 's/\r$//' -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'\$/\1/"; }
put() {   # put <fayl> <nom> <qiymat>: qatorni almashtiradi yoki qo'shadi
  K="$2" V="$3" awk 'BEGIN{k=ENVIRON["K"];v=ENVIRON["V"]} index($0,k"=")==1{if(!d)print k"="v;d=1;next} {print} END{if(!d)print k"="v}' "$1" > "$1.tmp" && cat "$1.tmp" > "$1" && rm -f "$1.tmp"
}
db_password() {   # parol buyruq qatorida emas, stdin orqali beriladi
  local q="'"; printf "alter user tishduxtir password '%s';\n" "${1//$q/$q$q}" | docker compose exec -T db psql -qX -v ON_ERROR_STOP=1 -U tishduxtir -d tishduxtir >/dev/null
}
api_ok() { for _ in $(seq 1 40); do docker compose exec -T api wget -q -O - http://127.0.0.1:3000/api/health >/dev/null 2>&1 </dev/null && return 0; sleep "${WAIT:-3}"; done; return 1; }

OLD_DB=$(get DB_PASSWORD); [ -n "$OLD_DB" ] || stop "DB_PASSWORD .env da yo'q"
HAS_MCP=""; [ -n "$(get MCP_KEY)" ] && HAS_MCP=1

echo "Tish Duxtir: kalitlarni almashtirish"
echo "Sayt 1-2 daqiqa ishlamaydi, keyin hamma xodim qaytadan kiradi."
read -rp "Boshlaymizmi? (ha/yo'q): " a; [ "$a" = "ha" ] || stop "Bekor qilindi, hech narsa o'zgarmadi"

# ---------- 1. Baza nusxasi (token so'rashdan oldin: xato bo'lsa hech narsa o'zgarmagan bo'ladi) ----------
echo; echo "Baza nusxasi olinmoqda…"
TS=$(date +%Y-%m-%d_%H%M)
docker compose exec -T backup sh -c "pg_dump -Fc -f /backups/db_${TS}_kalit.dump && test -s /backups/db_${TS}_kalit.dump" </dev/null || stop "Nusxa olinmadi — hech narsa o'zgarmadi"
echo "✓ Nusxa tayyor"

# ---------- 2. Telegram token ----------
NEW_TG=""; OLD_TG=$(get TELEGRAM_BOT_TOKEN)
if [ -n "$OLD_TG" ]; then
  echo
  echo "Telegram: @BotFather → /revoke → botingizni tanlang → yangi tokenni nusxalang."
  while :; do
    read -rsp "Yangi tokenni joylang va Enter (ko'rinmaydi; hozircha almashtirmaslik uchun shunchaki Enter): " NEW_TG; echo
    NEW_TG=$(printf '%s' "$NEW_TG" | tr -d '[:space:]')
    [ -z "$NEW_TG" ] && { echo "  Telegram token o'zgarmaydi."; break; }
    if ! [[ "$NEW_TG" =~ ^[0-9]+:[A-Za-z0-9_-]{30,}$ ]]; then echo "  Token to'liq emas, qayta nusxalang."; continue; fi
    if [ "$NEW_TG" = "$OLD_TG" ]; then echo "  Bu eski token. BotFather'da /revoke qilib, yangisini oling."; continue; fi
    if [ "${NEW_TG%%:*}" != "${OLD_TG%%:*}" ]; then echo "  Bu boshqa botning tokeni. Dastur botini tanlang."; continue; fi
    if printf '%s' "$NEW_TG" | docker compose exec -T api node -e '
      let t="";process.stdin.on("data",d=>t+=d).on("end",async()=>{try{
        const b=(process.env.TELEGRAM_API||"https://api.telegram.org").replace(/\/+$/,"");
        const r=await (await fetch(b+"/bot"+t+"/getMe",{signal:AbortSignal.timeout(20000)})).json();process.exit(r.ok?0:1)}catch{process.exit(1)}})' >/dev/null 2>&1
    then echo "  ✓ Token ishlayapti"; break; fi
    echo "  Telegram bu tokenni qabul qilmadi, qayta urinib ko'ring."
  done
fi

# ---------- 3. Yangi .env ----------
OLDF="$D/.env.eski"; NEWF="$D/.env.yangi"
cp "$ENVF" "$OLDF" && cp "$ENVF" "$NEWF" || stop ".env nusxalanmadi"
chmod 600 "$OLDF" "$NEWF"
if [ -n "$NEW_TG" ]; then put "$OLDF" TELEGRAM_BOT_TOKEN "$NEW_TG"; put "$NEWF" TELEGRAM_BOT_TOKEN "$NEW_TG"; fi   # eski token endi o'lik — qaytishda ham yangisi qoladi
NEW_DB=$(openssl rand -hex 32)
[ ${#NEW_DB} -eq 64 ] || stop "Kalit yaratilmadi"
put "$NEWF" DB_PASSWORD "$NEW_DB"
put "$NEWF" JWT_SECRET "$(openssl rand -hex 32)"
[ -n "$OLD_TG" ] && put "$NEWF" TELEGRAM_WEBHOOK_SECRET "$(openssl rand -hex 32)"
if [ -n "$HAS_MCP" ]; then put "$NEWF" MCP_KEY "$(openssl rand -hex 32)"; put "$NEWF" MCP_DB_PASSWORD "$(openssl rand -hex 32)"; fi

rollback() {
  trap '' INT TERM HUP
  echo; echo "✗ $1"; echo "Eski kalitlarga qaytarilmoqda…"
  cat "$OLDF" > "$ENVF"; db_password "$OLD_DB"
  docker compose up -d >/dev/null 2>&1
  for _ in 1 2 3 4 5; do db_password "$OLD_DB" && break; sleep "${WAIT:-3}"; done
  rm -f "$NEWF"
  if api_ok; then rm -f "$OLDF"; echo "✓ Dastur eski kalitlar bilan ishlayapti. Shu matnni Claude'ga yuboring."
  else echo "Dastur javob bermayapti. Eski kalitlar $OLDF faylida turibdi, uni o'chirmang va Claude'ga yozing."; fi
  exit 1
}
trap 'rollback "To'"'"'xtatildi"' INT TERM HUP

# ---------- 4. Almashtirish ----------
echo "Almashtirilmoqda (1-2 daqiqa)…"
db_password "$NEW_DB" || rollback "Baza paroli almashmadi"
cat "$NEWF" > "$ENVF"; chmod 600 "$ENVF"
docker compose up -d >/dev/null 2>&1 || rollback "Konteynerlar qayta ishga tushmadi"
api_ok || rollback "Dastur yangi kalitlar bilan ishga tushmadi"
echo "✓ Dastur va baza ishlayapti"
docker compose exec -T backup sh -c 'psql -qXc "select 1"' >/dev/null 2>&1 </dev/null || rollback "Zaxira nusxa xizmati bazaga ulanmadi"
echo "✓ Zaxira nusxa xizmati ishlayapti"
MCP_BAD=""
if [ -n "$HAS_MCP" ]; then
  MCP_BAD=1
  for _ in 1 2 3 4 5 6 7 8; do
    docker compose exec -T mcp node -e '
      fetch("http://127.0.0.1:3100/mcp/"+process.env.MCP_KEY,{method:"POST",headers:{"content-type":"application/json",accept:"application/json, text/event-stream"},
        body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/list"})}).then(async r=>process.exit(r.ok&&(await r.text()).includes("sql_sorov")?0:1)).catch(()=>process.exit(1))' >/dev/null 2>&1 </dev/null && { MCP_BAD=""; break; }
    sleep "${WAIT:-3}"
  done
  if [ -z "$MCP_BAD" ]; then echo "✓ Claude ulagichi (MCP) ishlayapti"; else echo "! Claude ulagichi javob bermadi. Dasturga ta'siri yo'q, Claude'ga yozing."; fi
fi
trap - INT TERM HUP
rm -f "$NEWF" "$OLDF"

echo; echo "✓ TAYYOR. Kalitlar almashtirildi, eskilari endi ishlamaydi."
[ -n "$OLD_TG" ] && [ -z "$NEW_TG" ] && echo "! Telegram token almashmadi. BotFather'da /revoke qilib, skriptni yana ishga tushiring."
if [ -n "$HAS_MCP" ]; then
  echo; echo "Oxirgi qadam: claude.ai'dagi Tish Duxtir ulagichining manzilini yangilash kerak."
  echo "Manzil ichida maxfiy kalit bor: rasmga olmang, chatga yozmang."
  read -rp "Manzilni ko'rsatish uchun Enter: " _
  H=$(get MCP_PUBLIC_URL); echo; echo "${H:-https://mcp.tishduxtir.com}/mcp/$(get MCP_KEY)"; echo
  read -rp "claude.ai'ga joylab bo'lgach Enter bosing (ekran tozalanadi): " _
  printf '\033[H\033[2J\033[3J'; echo "✓ Hammasi tugadi."
fi
