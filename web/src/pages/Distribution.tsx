import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Check, ChevronRight, Download, PieChart, X } from 'lucide-react';
import { toast } from 'sonner';
import { useOrg } from '@/lib/auth';
import { http } from '@/lib/api';
import { useAction } from '@/lib/hooks';
import { dmy, money, som } from '@/lib/format';
import { downloadXlsx, fileSafe, type XCell } from '@/lib/xlsx';
import { cx } from '@/components/ui';

interface Row { id: string | null; name: string; amount: number; days?: number; daily?: number; lunch?: number }
interface Dist { income: number; doctors: Row[]; technicians: Row[]; nurses: Row[]; fund_percent: number; fund: number; fund_used: number; profit: number }
interface Att { user_id: string; full_name: string; color: string; role: string; present: boolean; confirmed: boolean; rate: number; lunch: number }

/**
 * Kassa → Pul taqsimoti: kassaga tushgan pul qayerga ketadi.
 * Shifokorlar (prays ulushi), texniklar (lab narxi), hamshiralar (kunlik + obed), klinika fondi (%), qolgani — foyda.
 */
export function Distribution({ from, to, label }: { from: string; to: string; label: string }) {
  const { branch, can } = useOrg();
  const q = useQuery({ queryKey: ['cash', 'distribution', branch.id, from, to], queryFn: () => http.get<Dist>(`/api/cash/distribution?branch_id=${branch.id}&from=${from}&to=${to}`) });
  const [open, setOpen] = useState<string | null>(null);
  const d = q.data;
  if (!d) return null;
  const sum = (r: Row[]) => r.reduce((a, x) => a + x.amount, 0);
  const lines: { key: string; label: string; tone: string; amount: number; rows?: Row[]; hint?: string }[] = [
    { key: 'doc', label: 'Shifokorlarga', tone: '#7c3aed', amount: sum(d.doctors), rows: d.doctors, hint: 'praysdagi ulush, to‘lovga proporsional' },
    { key: 'tech', label: 'Texniklarga', tone: '#c026d3', amount: sum(d.technicians), rows: d.technicians, hint: 'lab narxi, to‘lovga proporsional' },
    { key: 'nurse', label: 'Hamshiralarga', tone: '#0891b2', amount: sum(d.nurses), rows: d.nurses, hint: 'kunlik + obed, tasdiqlangan kunlar' },
    { key: 'fund', label: `Klinika fondi ${d.fund_percent}%`, tone: '#d97706', amount: d.fund,
      hint: `xarajatlar uchun · ishlatildi ${money(d.fund_used)} · ${d.fund - d.fund_used >= 0 ? `qoldi ${money(d.fund - d.fund_used)}` : `oshib ketdi ${money(d.fund_used - d.fund)}`}` },
  ];
  const pct = (v: number) => (d.income ? Math.round((v * 100) / d.income) : 0);
  const per = from === to ? dmy(from) : `${dmy(from)} – ${dmy(to)}`;
  const exportXls = () => {
    const rows: XCell[][] = [[`Pul taqsimoti · ${branch.name} · ${per}`], [], ['Qism', 'Kim', 'Kunlar', 'Summa', '%'], ['Kassaga tushdi', '', '', d.income, 100]];
    for (const l of lines) {
      rows.push([l.label, '', '', l.amount, pct(l.amount)]);
      for (const r of l.rows ?? []) rows.push(['', r.name, r.days ?? '', r.amount, '']);
    }
    rows.push(['Fonddan ishlatildi', '', '', d.fund_used, ''], ['Fondda qoldi', '', '', d.fund - d.fund_used, '']);
    rows.push(['Klinika foydasi', '', '', d.profit, pct(d.profit)]);
    downloadXlsx(`Pul_taqsimoti_${fileSafe(branch.name)}_${from === to ? from : `${from}_${to}`}.xlsx`, [{ name: 'Taqsimot', rows, bold: [0, 2, 3, rows.length - 1], widths: [24, 28, 8, 16, 8] }]);
  };
  const NUM = 'text-right whitespace-nowrap tabular-nums';
  return (
    <section className="overflow-hidden rounded-2xl border border-line bg-white shadow-[0_1px_2px_rgba(7,18,30,.04),0_2px_8px_rgba(7,18,30,.04)]">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3.5">
        <PieChart size={18} className="text-primary" />
        <h3 className="m-0 flex-1 text-base font-semibold">{label} — pul taqsimoti</h3>
        <button type="button" onClick={exportXls} className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#16a34a]/40 bg-white px-2.5 text-[13px] font-medium text-[#15803d] hover:bg-[#f0fdf4]"><Download size={14} /> Excel</button>
      </div>
      {/* Ustun-diagramma: har bir qism ulushi */}
      {d.income > 0 && (
        <div className="flex h-3 overflow-hidden bg-muted">
          {lines.map((l) => l.amount > 0 && <span key={l.key} title={`${l.label}: ${pct(l.amount)}%`} style={{ width: `${pct(l.amount)}%`, background: l.tone }} />)}
          {d.profit > 0 && <span title={`Foyda: ${pct(d.profit)}%`} style={{ width: `${pct(d.profit)}%`, background: '#16a34a' }} />}
        </div>
      )}
      <div className="flex items-center justify-between gap-3 px-4 py-3 text-[15px]"><span>Kassaga tushdi</span><b className={NUM}>{som(d.income)}</b></div>
      {lines.map((l) => {
        const on = open === l.key, can_ = !!l.rows?.length;
        return (
          <div key={l.key} className="border-t border-line">
            <button type="button" onClick={() => can_ && setOpen(on ? null : l.key)} aria-expanded={can_ ? on : undefined} className={cx('flex w-full items-center gap-3 px-4 py-2.5 text-left', !can_ && 'cursor-default')}>
              <ChevronRight size={15} className={cx('flex-none text-sub transition-transform', on && 'rotate-90', !can_ && 'opacity-0')} />
              <span className="h-2.5 w-2.5 flex-none rounded-full" style={{ background: l.tone }} />
              <span className="flex min-w-0 flex-1 flex-col"><span className="text-[15px]">{l.label}</span>{l.hint && <span className="text-xs text-sub">{l.hint}</span>}</span>
              <span className="text-xs text-sub tabular-nums">{pct(l.amount)}%</span>
              <b className={cx(NUM, 'min-w-[130px] text-[#b91c1c]')}>−{som(l.amount)}</b>
            </button>
            {on && (
              <div className="pb-2 pl-14 pr-4">
                {l.rows!.map((r) => (
                  <div key={r.id ?? r.name} className="flex items-center justify-between gap-3 border-t border-muted py-1.5 text-sm">
                    <span>{r.name}{r.days !== undefined && <span className="text-xs text-sub"> · {r.days} kun · kunlik {money(r.daily)} + obed {money(r.lunch)}</span>}</span>
                    <span className={NUM}>{som(r.amount)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}
      <div className="flex items-center justify-between gap-3 border-t-2 border-line bg-ok-soft/40 px-4 py-3 text-base">
        <b>Klinika foydasi</b><span className="flex items-center gap-3"><span className="text-xs text-sub">{pct(d.profit)}%</span><b className={cx(NUM, d.profit < 0 ? 'text-bad' : 'text-ok')}>{som(d.profit)}</b></span>
      </div>
      {from === to && can('cashbox.view', branch.id) && <Attendance date={from} />}
    </section>
  );
}

/**
 * "Ishlaganlar": kelgan hamshiralarni belgilang → "Tasdiqlash" → har biriga kunlik + obed kassadan darhol xarajat (pul berildi).
 * Tasdiqlanganini faqat rahbar bekor qiladi (xarajat ham o'chadi).
 */
function Attendance({ date }: { date: string }) {
  const { branch, can, me } = useOrg();
  const q = useQuery({ queryKey: ['cash', 'attendance', branch.id, date], queryFn: () => http.get<Att[]>(`/api/attendance?branch_id=${branch.id}&date=${date}`) });
  const edit = can('cashbox.edit', branch.id);
  const inv = { invalidate: [['cash'], ['ledger'], ['money_moves']] as string[][] };
  const toggle = useAction((a: Att) => http.post('/api/attendance', { branch_id: branch.id, user_id: a.user_id, date, present: !a.present }), inv);
  const confirm = useAction(() => http.post<{ count: number; total: number }>('/api/attendance/confirm', { branch_id: branch.id, date }),
    { ...inv, onDone: (r) => toast.success(`Tasdiqlandi: ${r.count} ta hamshira · kassadan −${money(r.total)} so‘m`) });
  const undo = useAction((a: Att) => http.post('/api/attendance/unconfirm', { branch_id: branch.id, user_id: a.user_id, date }), { ...inv, success: 'Tasdiq bekor qilindi' });
  const list = q.data ?? [];
  const pending = list.filter((a) => a.present && !a.confirmed);
  const sumPending = pending.reduce((x, a) => x + Number(a.rate) + Number(a.lunch), 0);
  return (
    <div className="flex flex-col gap-2 border-t border-line bg-surface px-4 py-3">
      <span className="text-sm font-semibold">{dmy(date)} — ishlagan hamshiralar <span className="font-normal text-sub">(belgilang va «Tasdiqlash»ni bosing — kunlik + obed kassadan chiqadi)</span></span>
      {list.length === 0 && <span className="text-sm text-sub">Ro‘yxat bo‘sh. Sozlamalar → Maosh bo‘limida hamshiralarning kunlik summasi va obedini kiriting.</span>}
      <div className="flex flex-wrap gap-2">
        {list.map((a) => a.confirmed ? (
          <span key={a.user_id} className="inline-flex h-10 items-center gap-2 rounded-full border border-[#86efac] bg-[#dcfce7] px-3.5 text-sm text-[#166534]" title="Tasdiqlangan — pul berildi">
            <Check size={15} />{a.full_name}<span className="text-xs">−{money(Number(a.rate) + Number(a.lunch))} · berildi</span>
            {me.role === 'owner' && <button type="button" onClick={() => { if (confirm_('Tasdiq bekor qilinsinmi? Kassadagi xarajat ham o‘chadi.')) undo.mutate(a); }} aria-label={`${a.full_name}: tasdiqni bekor qilish`} className="ml-1 text-[#166534]/60 hover:text-bad"><X size={14} /></button>}
          </span>
        ) : (
          <button key={a.user_id} type="button" disabled={!edit || toggle.isPending} aria-pressed={a.present} onClick={() => toggle.mutate(a)}
            title={edit ? (a.present ? 'Olib tashlash' : 'Keldi deb belgilash') : 'Belgilash uchun kassa ruxsati kerak'}
            className={cx('inline-flex h-10 items-center gap-2 rounded-full border px-3.5 text-sm', a.present ? 'border-primary bg-primary text-white' : 'border-line bg-white text-fg hover:border-primary')}>
            <span className={cx('grid h-5 w-5 place-items-center rounded-full', a.present ? 'bg-white/25' : 'border border-line')}>{a.present && <Check size={13} />}</span>
            {a.full_name}<span className={cx('text-xs', a.present ? 'text-white/80' : 'text-sub')}>{money(a.rate)}{Number(a.lunch) ? ` + ${money(a.lunch)}` : ''}</span>
          </button>
        ))}
      </div>
      {edit && pending.length > 0 && (
        <button type="button" disabled={confirm.isPending} onClick={() => confirm.mutate(undefined)}
          className="inline-flex h-11 items-center gap-2 self-start rounded-lg bg-[#15803d] px-4 text-[15px] font-semibold text-white disabled:opacity-60">
          <Check size={18} /> Tasdiqlash — {pending.length} ta · kassadan −{money(sumPending)} so‘m
        </button>
      )}
    </div>
  );
}

const confirm_ = (t: string) => window.confirm(t);
