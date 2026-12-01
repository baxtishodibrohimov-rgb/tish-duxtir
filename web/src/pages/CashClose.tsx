import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight, Download, Lock, LockOpen } from 'lucide-react';
import { useOrg } from '@/lib/auth';
import { http } from '@/lib/api';
import { useAction } from '@/lib/hooks';
import { dmy, dmyhm, isoDate, money, som } from '@/lib/format';
import { downloadXlsx, fileSafe, type XCell } from '@/lib/xlsx';
import { Button, Card, Modal, PageLoader, cx } from '@/components/ui';

interface Box { id: string; name: string; method: string; opening: number; income: number; refund: number; expense: number; transfer_out: number; transfer_in: number; closing: number; ops: number }
interface Day { boxes: Box[]; total: { opening: number; income: number; refund: number; expense: number; closing: number; ops: number } }
interface Closing { id: string; close_date: string; totals: Day; closed_at: string; closed_by_name: string | null }

const useClosings = (from: string, to: string) => {
  const { branch } = useOrg();
  return useQuery({ queryKey: ['cash', 'closings', branch.id, from, to], queryFn: () => http.get<Closing[]>(`/api/cash/closings?branch_id=${branch.id}&from=${from}&to=${to}`) });
};

function BoxTable({ d }: { d: Day }) {
  const N = 'px-3 py-2 text-right whitespace-nowrap tabular-nums';
  return (
    <table className="w-full border-collapse text-sm">
      <thead><tr className="text-left text-xs text-sub">
        <th className="px-3 py-2 font-semibold">Kassa</th><th className="px-3 py-2 text-right font-semibold">Kun boshida</th><th className="px-3 py-2 text-right font-semibold">Kirim</th>
        <th className="px-3 py-2 text-right font-semibold">Chiqim</th><th className="px-3 py-2 text-right font-semibold">Kun oxirida</th>
      </tr></thead>
      <tbody>
        {d.boxes.map((b) => (
          <tr key={b.id} className="border-t border-line">
            <td className="px-3 py-2">{b.name}{(b.transfer_in > 0 || b.transfer_out > 0) && <div className="text-xs text-sub">kassalar orasida: +{money(b.transfer_in)} / −{money(b.transfer_out)}</div>}</td>
            <td className={cx(N, 'text-sub')}>{money(b.opening)}</td>
            <td className={cx(N, 'text-ok')}>+{money(b.income)}</td>
            <td className={cx(N, 'text-bad')}>−{money(b.expense + b.refund)}</td>
            <td className={cx(N, 'font-semibold')}>{money(b.closing)}</td>
          </tr>
        ))}
        <tr className="border-t-2 border-line font-semibold">
          <td className="px-3 py-2">Jami</td><td className={N}>{money(d.total.opening)}</td><td className={cx(N, 'text-ok')}>+{money(d.total.income)}</td>
          <td className={cx(N, 'text-bad')}>−{money(d.total.expense + d.total.refund)}</td><td className={N}>{money(d.total.closing)}</td>
        </tr>
      </tbody>
    </table>
  );
}

/** Kassa sahifasi tepasida (bitta kun tanlanganda): "Kassani yopish" yoki "Yopilgan" holati. */
export function DayClose({ date }: { date: string }) {
  const { branch, can, me } = useOrg();
  const cl = useClosings(date, date);
  const [open, setOpen] = useState(false);
  const pre = useQuery({ queryKey: ['cash', 'day', branch.id, date], enabled: open, queryFn: () => http.get<Day>(`/api/cash/day?branch_id=${branch.id}&date=${date}`) });
  const close = useAction(() => http.post('/api/cash/close', { branch_id: branch.id, date }), { invalidate: [['cash']], success: 'Kassa yopildi', onDone: () => setOpen(false) });
  const reopen = useAction((id: string) => http.del(`/api/cash/close/${id}`), { invalidate: [['cash']], success: 'Kassa qayta ochildi' });
  const c = cl.data?.[0];
  if (cl.isLoading) return null;
  if (c) return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-[#bbf7d0] bg-[#f0fdf4] px-4 py-2.5 text-sm text-[#166534]">
      <Lock size={17} /><b>{dmy(date)} — kassa yopilgan</b>
      <span className="text-[#15803d]">{c.closed_by_name ?? ''} · {dmyhm(c.closed_at)} · kun oxirida {som(c.totals.total.closing)}</span>
      <span className="flex-1" />
      <span className="text-xs">Bu kunga kirim yoki xarajat yozib bo‘lmaydi</span>
      {me.role === 'owner' && <Button size="sm" onClick={() => { if (window.confirm('Kassa qayta ochilsinmi?')) reopen.mutate(c.id); }}><LockOpen size={14} /> Qayta ochish</Button>}
    </div>
  );
  if (!can('cashbox.edit', branch.id) || date > isoDate(new Date())) return null;
  return (
    <>
      <div className="flex justify-end">
        <button type="button" onClick={() => setOpen(true)} className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#0f172a] px-4 text-sm font-semibold text-white"><Lock size={16} /> {dmy(date)} — kassani yopish</button>
      </div>
      {open && (
        <Modal open onClose={() => setOpen(false)} title={`Kassani yopish · ${dmy(date)} · ${branch.name}`} width={640}
          footer={<><Button onClick={() => setOpen(false)}>Bekor qilish</Button><span className="flex-1" /><Button variant="primary" loading={close.isPending} onClick={() => close.mutate(undefined)}><Lock size={15} /> Yopish</Button></>}>
          {!pre.data ? <PageLoader /> : (
            <div className="flex flex-col gap-3">
              <Card className="overflow-x-auto"><BoxTable d={pre.data} /></Card>
              <p className="m-0 text-sm text-sub">Yopilgandan keyin bu kunga kirim, xarajat yoki o‘tkazma qo‘shib, o‘zgartirib, o‘chirib bo‘lmaydi. Kun «Kassa → Hisobot» ro‘yxatiga tushadi.</p>
            </div>
          )}
        </Modal>
      )}
    </>
  );
}

/** Kassa → Hisobot: yopilgan kunlar ro'yxati (oy bo'yicha). */
export function Closings() {
  const { branch } = useOrg();
  const [ym, setYm] = useState(() => isoDate(new Date()).slice(0, 7));
  const [y, mo] = ym.split('-').map(Number);
  const from = `${ym}-01`, to = isoDate(new Date(y!, mo!, 0));
  const q = useClosings(from, to);
  const [open, setOpen] = useState<string | null>(null);
  const rows = q.data ?? [];
  const sum = (k: 'income' | 'expense' | 'refund') => rows.reduce((a, r) => a + Number(r.totals.total[k]), 0);
  const exportXls = () => {
    const out: XCell[][] = [[`Yopilgan kassalar · ${branch.name} · ${ym}`], [], ['Sana', 'Kassa', 'Kun boshida', 'Kirim', 'Chiqim', 'Kun oxirida', 'Kim yopdi']];
    for (const r of [...rows].reverse()) {
      for (const b of r.totals.boxes) out.push([dmy(r.close_date), b.name, b.opening, b.income, b.expense + b.refund, b.closing, r.closed_by_name ?? '']);
      out.push([dmy(r.close_date), 'Jami', r.totals.total.opening, r.totals.total.income, r.totals.total.expense + r.totals.total.refund, r.totals.total.closing, '']);
    }
    downloadXlsx(`Kassa_hisobot_${fileSafe(branch.name)}_${ym}.xlsx`, [{ name: 'Yopilgan kunlar', rows: out, bold: [0, 2], widths: [12, 18, 16, 16, 16, 16, 20] }]);
  };
  const N = 'px-3 py-2.5 text-right whitespace-nowrap tabular-nums';
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="m-0 text-base font-semibold">Yopilgan kassalar</h3>
        <input type="month" aria-label="Oy" value={ym} onChange={(e) => e.target.value && setYm(e.target.value)} className="h-9 rounded-lg border border-line bg-white px-2 text-sm" />
        <span className="flex-1" />
        <span className="text-sm text-sub">{rows.length} kun · kirim <b className="text-ok">{money(sum('income'))}</b> · chiqim <b className="text-bad">{money(sum('expense') + sum('refund'))}</b></span>
        <Button size="sm" onClick={exportXls}><Download size={14} /> Excel</Button>
      </div>
      <Card className="overflow-x-auto">
        <table className="w-full border-collapse text-sm">
          <thead><tr className="text-left text-xs text-sub">
            <th className="h-10 px-3 font-semibold">Sana</th><th className="px-3 text-right font-semibold">Kun boshida</th><th className="px-3 text-right font-semibold">Kirim</th>
            <th className="px-3 text-right font-semibold">Chiqim</th><th className="px-3 text-right font-semibold">Kun oxirida</th><th className="px-3 font-semibold">Kim yopdi</th>
          </tr></thead>
          <tbody>
            {rows.map((r) => {
              const on = open === r.id, t = r.totals.total;
              return [
                <tr key={r.id} onClick={() => setOpen(on ? null : r.id)} className="cursor-pointer border-t border-line hover:bg-surface">
                  <td className="px-3 py-2.5 font-medium"><span className="inline-flex items-center gap-1.5"><ChevronRight size={14} className={cx('text-sub transition-transform', on && 'rotate-90')} /><Lock size={13} className="text-ok" />{dmy(r.close_date)}</span></td>
                  <td className={cx(N, 'text-sub')}>{money(t.opening)}</td><td className={cx(N, 'text-ok')}>+{money(t.income)}</td>
                  <td className={cx(N, 'text-bad')}>−{money(t.expense + t.refund)}</td><td className={cx(N, 'font-semibold')}>{money(t.closing)}</td>
                  <td className="px-3 py-2.5 text-sub">{r.closed_by_name ?? '—'} · {dmyhm(r.closed_at)}</td>
                </tr>,
                on && <tr key={r.id + 'd'}><td colSpan={6} className="bg-surface px-4 pb-3"><Card className="overflow-x-auto"><BoxTable d={r.totals} /></Card></td></tr>,
              ];
            })}
            {rows.length === 0 && <tr><td colSpan={6} className="p-8 text-center text-sub">{q.isLoading ? 'Yuklanmoqda…' : 'Bu oyda yopilgan kun yo‘q. Kassalar sahifasida bitta kunni tanlab «Kassani yopish»ni bosing.'}</td></tr>}
          </tbody>
        </table>
      </Card>
    </div>
  );
}
