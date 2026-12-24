// Rasm va oylik: rasm kutayotgan bemorlar. Shifokorda — «Rasm yuklash», rahbarda — «Rasmsiz hisoblash».
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Camera, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { http } from '@/lib/api';
import { useOrg } from '@/lib/auth';
import { dmy, money } from '@/lib/format';
import { navigate } from '@/lib/router';
import { Card, cx } from '@/components/ui';

interface PhotoDay { patient_id: string; name: string; day: string; amount: number; held: boolean }
interface Status { on: boolean; hold: boolean; today: string | null; missing: PhotoDay[]; seen: number; done: number; earned: number }

export function PhotoWait({ userId, mine }: { userId: string; mine?: boolean }) {
  const { me, can } = useOrg();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['ledger', 'photos', userId], queryFn: () => http.get<Status>(`/api/photo-status?user_id=${userId}`) });
  const [busy, setBusy] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const s = q.data;
  if (!s?.on) return null;
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: ['ledger'] }), qc.invalidateQueries({ queryKey: ['record_files'] })]);
  const key = (d: PhotoDay) => `${d.patient_id}|${d.day}`;
  const run = async (d: PhotoDay, f: () => Promise<unknown>, done: () => void) => {
    setBusy(key(d));
    try { await f(); await refresh(); done(); } catch (e) { toast.error((e as Error).message); } finally { setBusy(null); }
  };
  const upload = (d: PhotoDay, files: File[]) => run(d, async () => {
    for (const f of files) {
      const fd = new FormData();
      fd.append('patient_id', d.patient_id); fd.append('kind', 'image'); fd.append('for_day', d.day); fd.append('file', f);
      await http.post('/api/files', fd);
    }
  }, () => toast.success(d.amount > 0 ? `Rasm yuklandi: +${money(d.amount)} so‘m` : 'Rasm yuklandi'));
  const waive = (d: PhotoDay, on: boolean) => http.post('/api/photo-waivers', { patient_id: d.patient_id, user_id: userId, day: d.day, on });
  const skip = (d: PhotoDay) => run(d, () => waive(d, true), () => toast.success(`${d.name}: rasmsiz hisoblandi`, { duration: 8000,
    action: { label: 'Qaytarish', onClick: () => void run(d, () => waive(d, false), () => toast.success('Qaytarildi')) } }));

  const wait = s.missing.reduce((a, d) => a + d.amount, 0);
  const todayWait = s.missing.filter((d) => d.day === s.today).reduce((a, d) => a + d.amount, 0);
  const shown = all ? s.missing : s.missing.slice(0, 10);
  const upBtn = 'inline-flex h-9 flex-none items-center gap-1.5 rounded-lg px-3 text-sm font-medium';
  return (
    <Card className={cx('overflow-hidden', s.missing.length > 0 && 'border-[#fcd34d]')}>
      <div className={cx('flex flex-col gap-1 px-4 py-3', s.missing.length > 0 ? 'bg-[#fffbeb]' : 'bg-ok-soft')}>
        <b className="flex items-center gap-2 text-base"><Camera size={18} />
          {s.missing.length === 0 ? 'Hamma rasmlar joyida' : mine ? (wait > 0 ? `Rasm yuklang: hisobingizga +${money(wait)} so‘m qo‘shiladi` : 'Rasm yuklang') : `Rasm kutilmoqda: ${s.missing.length} ta ish, ${money(wait)} so‘m`}</b>
        {s.seen > 0 && <span className="text-sm">Bugun {s.seen} ta bemor · rasm yuklandi {s.done} ta, yuklanmadi {s.seen - s.done} ta · taxminan ishlangan <b>{money(s.earned)}</b> so‘m{todayWait > 0 && <>, shundan <b>{money(todayWait)}</b> rasm kutmoqda</>}</span>}
        {!mine && s.missing.length > 0 && <span className="text-xs text-sub">{s.hold ? '«To‘xtatildi» yozuvi borlari qarzga qo‘shilmagan. Rasm yuklansa, o‘zi qo‘shiladi.' : 'Hozir faqat ogohlantirish: bu summa qarzga qo‘shilgan, shifokorning o‘ziga esa ko‘rinmaydi.'}</span>}
      </div>
      {shown.map((d) => {
        const b = busy === key(d);
        return (
          <div key={key(d)} className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-line px-4 py-2 text-sm">
            <span className="w-20 flex-none text-sub">{d.day === s.today ? 'Bugun' : dmy(d.day)}</span>
            <button type="button" onClick={() => navigate(`/patients/${d.patient_id}`)} className="order-first min-w-0 basis-full truncate text-left font-medium text-primary sm:order-none sm:flex-1 sm:basis-0">{d.name}</button>
            <span className="flex-1 text-right tabular-nums sm:flex-none">{d.amount > 0 ? <b>+{money(d.amount)}</b> : <span className="text-xs text-sub">to‘lovsiz</span>}{!mine && d.held && d.amount > 0 && <span className="ml-1.5 text-xs text-bad">to‘xtatildi</span>}</span>
            {mine && can('patients.edit') && (
              <label className={cx(upBtn, 'cursor-pointer bg-primary text-white hover:bg-primary-hover', b && 'pointer-events-none opacity-60')}>
                {b ? <Loader2 size={15} className="animate-spin" /> : <Camera size={15} />} Rasm yuklash
                <input type="file" accept="image/*" multiple disabled={b} aria-label={`${d.name}, ${dmy(d.day)}: rasm yuklash`} className="sr-only"
                  onChange={(e) => { const f = Array.from(e.target.files ?? []); if (f.length) void upload(d, f); e.target.value = ''; }} />
              </label>
            )}
            {!mine && me.role === 'owner' && <button type="button" disabled={b} onClick={() => void skip(d)} title="Bu ishga rasm kerak emas" className={cx(upBtn, 'border border-line bg-white hover:bg-muted disabled:opacity-60')}>Rasmsiz hisoblash</button>}
          </div>
        );
      })}
      {s.missing.length > shown.length && <button type="button" onClick={() => setAll(true)} className="w-full border-t border-line py-2 text-sm text-primary">Yana {s.missing.length - shown.length} ta</button>}
    </Card>
  );
}
