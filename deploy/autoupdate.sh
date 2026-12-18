#!/bin/sh
# Tish Duxtir: saytdagi «Dasturni yangilash» tugmasi uchun server skripti.
# Cron har daqiqada (root) ishga tushiradi:
#   * * * * * /bin/sh /opt/tish-duxtir/deploy/autoupdate.sh >/dev/null 2>&1
# Sayt (api) faqat update/request faylini qoldiradi; git pull va docker compose ni shu skript bajaradi.
# Fayllar (deploy/update/, api ichida /data/update):
#   current.txt  — ishlayotgan versiya: sha<TAB>sana<TAB>izoh
#   pending.txt  — GitHub'dagi yangi o'zgarishlar (har qator: sha<TAB>sana<TAB>izoh)
#   status.txt   — state=idle|pulling|building|checking|done|failed, at=, from=, to=, error=
#   log.txt      — oxirgi yangilanish jurnali
#   request      — tugma bosilganda paydo bo'ladi; check — «Tekshirish» bosilganda

# git pull bu faylni ishlayotgan paytda almashtirishi mumkin — nusxadan ishlaymiz.
if [ "${TD_COPY:-}" != 1 ]; then
  cp "$0" /tmp/td-autoupdate.sh && TD_COPY=1 TD_SELF="$0" exec /bin/sh /tmp/td-autoupdate.sh
fi

PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
SELF=${TD_SELF:-/opt/tish-duxtir/deploy/autoupdate.sh}
D=$(cd "$(dirname "$SELF")" && pwd)
REPO=$(cd "$D/.." && pwd)
U="$D/update"
BRANCH=main

mkdir -p "$U"
chown 1000:1000 "$U" 2>/dev/null   # api konteyneri "node" (uid 1000) foydalanuvchisi yoza olsin
exec 9>"$U/.lock"
flock -n 9 || exit 0

now() { date -u +%Y-%m-%dT%H:%M:%SZ; }
status() {   # status <state> [error]
  {
    echo "state=$1"; echo "at=$(now)"; echo "from=${FROM:-}"; echo "to=${TO:-}"
    echo "error=$(printf '%s' "${2:-}" | tr '\n\t' '  ' | cut -c1-500)"
  } > "$U/status.tmp" && mv "$U/status.tmp" "$U/status.txt"
  chown 1000:1000 "$U/status.txt" 2>/dev/null
}
info() {
  git -C "$REPO" log -1 --format='%h%x09%cI%x09%s' HEAD > "$U/current.tmp" 2>/dev/null && mv "$U/current.tmp" "$U/current.txt"
  git -C "$REPO" log --format='%h%x09%cI%x09%s' "HEAD..origin/$BRANCH" 2>/dev/null | head -100 > "$U/pending.tmp" && mv "$U/pending.tmp" "$U/pending.txt"
  chown 1000:1000 "$U/current.txt" "$U/pending.txt" 2>/dev/null
}
fetch() { git -C "$REPO" fetch -q origin "$BRANCH" 2>&1; }

# Yangilash so'ralmagan bo'lsa: har 5 daqiqada (yoki «Tekshirish» bosilganda) GitHub'dan yangiliklarni bilib qo'yamiz.
if [ ! -f "$U/request" ]; then
  min=$(date +%M | sed 's/^0//')
  if [ -f "$U/check" ] || [ $((min % 5)) -eq 0 ] || [ ! -f "$U/pending.txt" ]; then
    rm -f "$U/check"
    fetch >/dev/null
  fi
  info
  [ -f "$U/status.txt" ] || status idle
  exit 0
fi

# ---------------- Yangilash ----------------
rm -f "$U/request"
FROM=$(git -C "$REPO" rev-parse --short HEAD 2>/dev/null)
TO=""
LOG="$U/log.txt"
: > "$LOG"; chown 1000:1000 "$LOG" 2>/dev/null
say() { echo "[$(date +%H:%M:%S)] $*" >> "$LOG"; }

say "Yangilash boshlandi (hozirgi versiya: $FROM)"
status pulling
if ! fetch >> "$LOG" 2>&1 || ! git -C "$REPO" merge --ff-only "origin/$BRANCH" >> "$LOG" 2>&1; then
  say "XATO: GitHub'dan kodni olib bo'lmadi"
  status failed "GitHub'dan kodni olib bo'lmadi (git pull)"
  info; exit 1
fi
TO=$(git -C "$REPO" rev-parse --short HEAD)
say "Kod olindi: $FROM → $TO"
info

status building
say "Qurilmoqda va qayta ishga tushirilmoqda (2–5 daqiqa)…"
cd "$D" || exit 1
if ! docker compose up -d --build >> "$LOG" 2>&1; then
  say "XATO: docker compose up muvaffaqiyatsiz"
  status failed "Qurishda xato (docker compose up) — jurnalni ko'ring"
  exit 1
fi
# Ba'zan web konteyneri yangilanmay qoladi — ishlamayotgan bo'lsa majburan qayta yaratamiz.
for s in api web; do
  if [ -z "$(docker compose ps --status running -q "$s" 2>/dev/null)" ]; then
    say "$s ishlamayapti — qayta yaratilmoqda"
    docker compose up -d --force-recreate "$s" >> "$LOG" 2>&1
  fi
done

status checking
say "Sayt javob berishini kutyapmiz…"
ok=""
for i in $(seq 1 40); do
  if docker compose exec -T api wget -q -O - http://127.0.0.1:3000/api/health >/dev/null 2>&1; then ok=1; break; fi
  sleep 3
done
if [ -z "$ok" ]; then
  say "XATO: API 2 daqiqada javob bermadi"
  docker compose logs api --tail 40 >> "$LOG" 2>&1
  status failed "Yangi versiya ishga tushmadi — jurnalni ko'ring"
  exit 1
fi

docker image prune -f >/dev/null 2>&1   # eski (nomsiz) obrazlar disk to'ldirmasin
say "Tayyor: $TO versiyasi ishlayapti"
status done
info
