import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, Download, Loader2, RefreshCw, Terminal } from 'lucide-react';
import { toast } from 'sonner';
import { http } from '@/lib/api';
import { useAction } from '@/lib/hooks';
import { dmyhm } from '@/lib/format';
import { Button, Card, cx } from '@/components/ui';

interface Commit { sha: string; date: string; subject: string }
interface St {
  configured: boolean; last_seen: string | null; current: Commit | null; pending: Commit[]; requested: boolean; checking: boolean;
  status: { state: string; at: string | null; from: string | null; to: string | null; error: string | null }; log: string;
}

const STEP: Record<string, string> = {
  pulling: 'GitHub’dan yangi kod olinmoqda…',
  building: 'Dastur qurilmoqda va qayta ishga tushirilmoqda (2–5 daqiqa)…',
  checking: 'Sayt ishlayotgani tekshirilmoqda…',
};

/** Sozlamalar → Dasturni yangilash (faqat ega). Tugma serverga so'rov qoldiradi, serverdagi skript yangilaydi. */
export function UpdateSettings() {
  const [down, setDown] = useState(false);       // yangilanish paytida server javob bermayapti
  const [log, setLog] = useState(false);
  const started = useRef<string | null>(null);   // sahifa ochilganda ishlayotgan versiya
  const q = useQuery({
    queryKey: ['update'],
    queryFn: async () => {
      try { const r = await http.get<St>('/api/update'); setDown(false); return r; } catch (e) { setDown(true); throw e; }
    },
    retry: false,
    refetchInterval: (qq) => {
      const d = qq.state.data;
      const busy = down || d?.requested || d?.checking || ['pulling', 'building', 'checking'].includes(d?.status.state ?? '');
      return busy ? 3000 : 60_000;
    },
  });
  const s = q.data;
  useEffect(() => { if (s?.current && !started.current) started.current = s.current.sha; }, [s?.current]);

  const run = useAction(() => http.post('/api/update/run'), { onDone: () => { toast.success('Yangilash so‘raldi — bir daqiqa ichida boshlanadi'); void q.refetch(); } });
  const check = useAction(() => http.post('/api/update/check'), { onDone: () => { toast('Tekshirilmoqda — bir daqiqa ichida natija chiqadi'); void q.refetch(); } });

  if (!s && !down) return null;
  const state = s?.status.state ?? 'idle';
  const busy = down || !!s?.requested || ['pulling', 'building', 'checking'].includes(state);
  const fresh = !!s?.current && !!started.current && s.current.sha !== started.current && state === 'done';

  return (
    <div className="flex max-w-[900px] flex-col gap-4">
      <Card className="flex flex-col gap-3 p-5 text-sm">
        <h2 className="m-0 flex items-center gap-2 text-base font-semibold"><Download size={18} className="text-primary" />Dasturni yangilash</h2>

        {s && !s.configured && (
          <div className="flex items-start gap-2 rounded-lg bg-warn-soft p-3 text-warn">
            <Terminal size={16} className="mt-0.5 flex-none" />
            <span>Serverdagi yangilash skripti ishlamayapti{s.last_seen ? ` (oxirgi marta ${dmyhm(s.last_seen)} da ko‘rindi)` : ''}. Bir martalik sozlash kerak — README: «Dasturni yangilash tugmasi».</span>
          </div>
        )}

        {s?.current && (
          <div className="text-sub">Hozirgi versiya: <code className="rounded bg-muted px-1.5 py-0.5 text-fg">{s.current.sha}</code> · {dmyhm(s.current.date)} — {s.current.subject}</div>
        )}

        {busy ? (
          <div className="flex items-center gap-2 rounded-lg bg-primary-soft p-3 font-medium text-primary">
            <Loader2 size={16} className="animate-spin" />
            {down ? 'Server qayta ishga tushmoqda… sahifani yopmang.' : s?.requested ? 'Navbatda — bir daqiqa ichida boshlanadi…' : STEP[state]}
          </div>
        ) : fresh ? (
          <div className="flex flex-wrap items-center gap-3 rounded-lg bg-ok-soft p-3 font-medium text-ok">
            <CheckCircle2 size={16} /> Yangi versiya o‘rnatildi.
            <Button size="sm" variant="primary" onClick={() => window.location.reload()}>Sahifani yangilash</Button>
          </div>
        ) : state === 'failed' ? (
          <div className="flex items-start gap-2 rounded-lg bg-bad-soft p-3 text-bad">
            <AlertTriangle size={16} className="mt-0.5 flex-none" />
            <span>Oxirgi yangilash muvaffaqiyatsiz: {s?.status.error || 'noma’lum xato'}{s?.status.at ? ` (${dmyhm(s.status.at)})` : ''}. Sayt eski versiyada ishlashda davom etadi.</span>
          </div>
        ) : state === 'done' && s?.status.at ? (
          <div className="flex items-center gap-2 text-ok"><CheckCircle2 size={16} /> Oxirgi yangilash: {dmyhm(s.status.at)} — muvaffaqiyatli</div>
        ) : null}

        {s && !busy && (
          s.pending.length ? (
            <div className="flex flex-col gap-2">
              <div className="font-medium">Yangi o‘zgarishlar: {s.pending.length} ta</div>
              <ul className="m-0 flex max-h-72 list-none flex-col gap-1.5 overflow-auto rounded-lg bg-surface p-3">
                {s.pending.map((c) => (
                  <li key={c.sha} className="flex gap-2"><span className="flex-none text-sub tabular-nums">{dmyhm(c.date)}</span><span>{c.subject}</span></li>
                ))}
              </ul>
              <div className="flex flex-wrap items-center gap-3">
                <Button variant="primary" loading={run.isPending} disabled={!s.configured} onClick={() => run.mutate(undefined)}><Download size={15} /> Yangilash</Button>
                <span className="text-sub">Yangilanish paytida sayt 2–5 daqiqa ishlamaydi — qabul bo‘lmagan paytda bosing.</span>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-3">
              <span className="flex items-center gap-2 text-ok"><CheckCircle2 size={16} /> Eng so‘nggi versiya o‘rnatilgan</span>
              <Button size="sm" loading={check.isPending || s.checking} disabled={!s.configured} onClick={() => check.mutate(undefined)}><RefreshCw size={14} /> Yangilikni tekshirish</Button>
            </div>
          )
        )}

        {!!s?.log && (
          <div>
            <button type="button" onClick={() => setLog(!log)} className="text-primary">{log ? 'Jurnalni yashirish' : 'Oxirgi yangilash jurnali'}</button>
            {log && <pre className={cx('m-0 mt-2 max-h-80 overflow-auto rounded-lg bg-surface p-3 text-xs whitespace-pre-wrap')}>{s.log}</pre>}
          </div>
        )}
      </Card>
    </div>
  );
}
