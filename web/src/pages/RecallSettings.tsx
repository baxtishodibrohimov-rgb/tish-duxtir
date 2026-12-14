import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { BellRing, Check, Copy, RefreshCw, Send } from 'lucide-react';
import { toast } from 'sonner';
import { http } from '@/lib/api';
import { useAction } from '@/lib/hooks';
import { dmyhm } from '@/lib/format';
import { Button, Card, Toggle, cx } from '@/components/ui';

interface Chat { chat_id: string; name: string | null; username: string | null; last_in_at: string | null; recall: boolean; last_error: string | null; last_sent_at: string | null; bot: boolean }
interface St { bot: boolean; owner_linked: boolean; code: string | null; connection: { id: string; enabled: boolean } | null; chats: Chat[]; pending: number; tomorrow: number; conn_seen: number }

/** Sozlamalar → Bemor chaqirish: eslatish statusi bor bemorlar haqida xodimlarga Telegram eslatmalari. */
export function RecallSettings() {
  const q = useQuery({ queryKey: ['recall', 'status'], queryFn: () => http.get<St>('/api/recall/status') });
  const pv = useQuery({ queryKey: ['recall', 'preview'], queryFn: () => http.get<{ plan: string; footer: string }>('/api/recall/preview') });
  const [show, setShow] = useState(false);
  const code = useAction(() => http.post('/api/recall/code'), { onDone: () => { void q.refetch(); } });
  const tog = useAction(({ id, v }: { id: string; v: boolean }) => http.patch(`/api/recall/chats/${id}`, { recall: v }), { onDone: () => { void q.refetch(); } });
  const test = useAction(() => http.post<{ sent: number; total: number }>('/api/recall/test'), { onDone: (r) => { toast.success(`Yuborildi: ${r.sent} / ${r.total} xodim`); void q.refetch(); } });
  const s = q.data;
  if (!s) return null;
  const fresh = (c: Chat) => !!c.last_in_at && Date.now() - +new Date(c.last_in_at) < 24 * 3600_000;
  const step = (n: number, done: boolean) => <span className={cx('grid h-6 w-6 flex-none place-items-center rounded-full text-xs font-bold', done ? 'bg-ok text-white' : 'bg-primary text-white')}>{done ? <Check size={14} /> : n}</span>;
  if (!s.bot) return <Card className="p-5 text-sm text-sub">Telegram bot sozlanmagan — serverdagi .env faylga TELEGRAM_BOT_TOKEN qo‘shing.</Card>;
  return (
    <div className="flex max-w-[900px] flex-col gap-4">
      <Card className="flex flex-col gap-2 p-5 text-sm">
        <h2 className="m-0 flex items-center gap-2 text-base font-semibold"><BellRing size={18} className="text-primary" />Bemor chaqirish eslatmalari</h2>
        <p className="m-0 text-sub">Faqat <b>eslatish statusi</b> (1 oy, 3 oy…) bor bemorlar uchun. Chaqirish sanasi = oxirgi tashrif (yoki status berilgan kun) + statusdagi oylar.
          Yakshanba 09:00 da bir oylik reja (haftalar bo‘yicha), har kuni 09:00, 12:00, 15:00, 18:00 da hali yozilmaganlar, har kuni 09:00 da ertaga keladiganlar yuboriladi.
          Bemor shu yoki keyingi haftaga yozilsa — ro‘yxatdan o‘zi chiqadi.
          Xodim istalgan vaqtda sizga (yoki botga) <b>chaqiruv</b> deb yozsa — bir oylik rejani oladi.</p>
        <div className="mt-1 flex flex-wrap gap-4"><span>Hozir chaqirish kerak: <b>{s.pending}</b> ta</span><span>Ertaga keladi: <b>{s.tomorrow}</b> ta</span>
          <button type="button" onClick={() => setShow(!show)} className="text-primary">{show ? 'Yashirish' : 'Bir oylik rejani ko‘rish'}</button>
          {s.chats.some((c) => c.recall) && <Button size="sm" loading={test.isPending} onClick={() => test.mutate(undefined)}><Send size={14} /> Hozir Telegramga yuborish</Button>}</div>
        {show && <pre className="m-0 max-h-80 overflow-auto rounded-lg bg-surface p-3 text-xs whitespace-pre-wrap">{pv.data?.plan ?? 'Yuklanmoqda…'}{pv.data?.footer}</pre>}
      </Card>

      <Card className="flex flex-col gap-3 p-5 text-sm">
        <h3 className="m-0 text-[15px] font-semibold">Biznes akkauntni ulash (xabar sizning nomingizdan boradi)</h3>
        <div className="flex items-start gap-3">{step(1, s.owner_linked)}
          <div className="flex flex-1 flex-col gap-1.5">
            {s.owner_linked ? <span className="font-medium text-ok">Akkauntingiz bog‘langan</span> : <>
              <span>Botga o‘z Telegramingizdan quyidagi buyruqni yozing:</span>
              {s.code ? <span className="flex items-center gap-2"><code className="rounded bg-muted px-2 py-1 text-[13px]">/biznes {s.code}</code>
                <button type="button" aria-label="Nusxa olish" onClick={() => void navigator.clipboard?.writeText(`/biznes ${s.code}`)} className="text-sub hover:text-fg"><Copy size={15} /></button></span>
                : <Button size="sm" className="self-start" loading={code.isPending} onClick={() => code.mutate(undefined)}>Kod olish</Button>}
            </>}
          </div>
        </div>
        <div className="flex items-start gap-3">{step(2, !!s.connection?.enabled)}
          <div className="flex flex-1 flex-col gap-1">
            {s.connection?.enabled ? <span className="font-medium text-ok">Bot biznes akkauntga ulangan</span> : <>
              {s.owner_linked && s.conn_seen > 0 && <span className="text-warn">Bot boshqa Telegram akkauntga ulangan ko‘rinadi. «/biznes» kodini aynan biznes akkaunt (Premium) egasining Telegramidan yuboring.</span>}
              {s.owner_linked && s.conn_seen === 0 && <span className="text-warn">Server hali biznes ulanishni ko‘rmadi. Ulanishni bir marta o‘chirib qayta yoqing yoki xodimingiz sizga yangi xabar yozsin.</span>}
              <span>BotFather → botingiz → <b>Secretary Mode</b> ni yoqing.</span>
              <span>Telegram → Sozlamalar → <b>Telegram для бизнеса → Автоматизация чатов</b> → botning <b>@username</b>ini yozing.</span>
            </>}
          </div>
        </div>
        <div className="flex items-start gap-3">{step(3, s.chats.some((c) => c.recall))}
          <span className="flex-1">Quyidagi ro‘yxatdan eslatma oladigan xodimlarni belgilang. Xodim ro‘yxatda paydo bo‘lishi uchun u sizga Telegramda istalgan xabar yozishi kerak.</span>
        </div>
        <Button size="sm" className="self-start" onClick={() => void q.refetch()}><RefreshCw size={14} /> Yangilash</Button>
      </Card>

      <Card className="overflow-x-auto">
        <div className="flex items-center gap-2 border-b border-line bg-muted px-4 py-2 text-sm font-semibold">Xodimlar (sizga Telegramda yozganlar)
          <span className="flex-1" />
          {s.chats.some((c) => c.recall) && <Button size="sm" loading={test.isPending} onClick={() => test.mutate(undefined)}><Send size={14} /> Hozir Telegramga yuborish</Button>}
        </div>
        {s.chats.length === 0 && <div className="p-6 text-center text-sm text-sub">Hali hech kim yo‘q. Bot biznes akkauntga ulangach, sizga yozgan xodimlar shu yerda chiqadi.</div>}
        {s.chats.map((c) => (
          <div key={c.chat_id} className="flex items-center gap-3 border-t border-line px-4 py-2.5 text-sm first:border-t-0">
            <Toggle on={c.recall} label={`${c.name ?? c.chat_id}: eslatma oladi`} onChange={(v) => tog.mutate({ id: c.chat_id, v })} />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="font-medium">{c.name ?? '—'}{c.username && <span className="font-normal text-sub"> @{c.username}</span>}</span>
              <span className={cx('text-xs', fresh(c) ? 'text-ok' : 'text-warn')}>
                {c.last_in_at ? `oxirgi yozgani: ${dmyhm(c.last_in_at)}` : 'hali yozmagan'}{!fresh(c) && (c.bot ? ' · 24 soatdan oshgan — bot orqali boradi' : ' · 24 soatdan oshgan — xabar bormasligi mumkin')}
              </span>
              {c.last_error && <span className="text-xs text-bad">Oxirgi xabar bormadi: {c.last_error}</span>}
            </span>
          </div>
        ))}
      </Card>
    </div>
  );
}
