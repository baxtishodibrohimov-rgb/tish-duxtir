import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowDownToLine, Download, FilePlus2, Pencil, Plus, Send, Trash2, UserRound, Wallet, X } from 'lucide-react';
import { useOrg } from '@/lib/auth';
import { db, http } from '@/lib/api';
import { useAction, useList } from '@/lib/hooks';
import { dmy, isoDate, money, movedAt } from '@/lib/format';
import { downloadXlsx, fileSafe } from '@/lib/xlsx';
import { LAB_STATUS, type LabOrder, type TechRow, type TechSum } from '@/lib/lab';
import type { Cashbox } from '@/lib/types';
import { CounterpartyForm } from '@/components/CounterpartyForm';
import { TelegramLink } from '@/components/TelegramLink';
import { Button, Card, Confirm, Field, Input, Modal, PageLoader, Select, cx } from '@/components/ui';

const Z: TechSum = { planned: 0, earned: 0, invoices: 0, reserved: 0, sent: 0, paid: 0, to_reserve: 0, held: 0, debt: 0 };
const sumOf = (r: Partial<TechSum>): TechSum => ({ ...Z, ...r });

/**
 * Texniklar ro'yxati. Qarz = texnik narxi (barcha buyurtmalar) + qo'lda ochilgan hisoblar − berilgan.
 * Bemor to'lagan qismiga mos pul "ajratish kerak" bo'ladi; ajratilgani "Texnik puli" kassasida turadi.
 */
export function TechList({ onOpen }: { onOpen: (id: string) => void }) {
  const { can, branch } = useOrg();
  const [add, setAdd] = useState(false);
  const [arch, setArch] = useState(false);
  const q = useQuery({ queryKey: ['lab', 'technicians', branch.id], queryFn: () => http.get<TechRow[]>(`/api/lab/technicians?branch_id=${branch.id}`) });
  if (q.isLoading) return <PageLoader />;
  const rows = (q.data ?? []).filter((r) => arch || !r.archived);
  const tot = rows.reduce((a, r) => { const s = sumOf(r); return { planned: a.planned + s.planned + s.invoices, to_reserve: a.to_reserve + s.to_reserve, held: a.held + s.held, paid: a.paid + s.paid, debt: a.debt + s.debt }; },
    { planned: 0, to_reserve: 0, held: 0, paid: 0, debt: 0 });
  const H = 'h-10 border-b border-line px-3 text-left text-xs font-semibold whitespace-nowrap text-sub';
  const N = 'px-3 py-2.5 text-right tabular-nums';
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        {can('cashbox.edit') && <button type="button" onClick={() => setAdd(true)} className="inline-flex h-9 items-center gap-1.5 rounded-[3px] bg-primary px-3.5 text-sm text-white"><Plus size={15} /> Texnik qo‘shish</button>}
        <label className="flex items-center gap-1.5 text-sm text-sub"><input type="checkbox" checked={arch} onChange={(e) => setArch(e.target.checked)} /> Arxiv</label>
        <span className="flex-1" />
        <span className="text-sm text-sub">{branch.name} bo‘yicha · Ajratish kerak: <b className="text-[#7c3aed]">{money(tot.to_reserve)}</b> · Jami qarz: <b className={tot.debt > 0 ? 'text-bad' : 'text-fg'}>{money(tot.debt)} so‘m</b></span>
      </div>
      <Card className="overflow-x-auto">
        <table className="w-full border-collapse text-sm">
          <thead><tr>
            <th className={H}>Texnik</th><th className={H}>Telefon</th><th className={cx(H, 'text-right')}>Buyurtmalar</th>
            <th className={cx(H, 'text-right')} title="Buyurtmalarning texnik narxi + qo‘lda ochilgan hisoblar">Umumiy ish</th>
            <th className={cx(H, 'text-right')} title="Bemorlar to‘lagan qismiga mos, hali ajratilmagan">Ajratish kerak</th>
            <th className={cx(H, 'text-right')} title="«Texnik puli» kassasida turgan, hali texnikka berilmagan">Ajratilgan</th>
            <th className={cx(H, 'text-right')}>Berilgan</th><th className={cx(H, 'text-right')}>Qarz</th>
          </tr></thead>
          <tbody>
            {rows.map((r) => {
              const s = sumOf(r);
              return (
                <tr key={r.id} onClick={() => onOpen(r.id)} className={cx('cursor-pointer border-t border-line hover:bg-surface', r.archived && 'text-faint')}>
                  <td className="px-3 py-2.5"><span className="inline-flex items-center gap-1.5 font-medium text-primary"><UserRound size={14} />{r.name}</span></td>
                  <td className="px-3 py-2.5">{r.phone}</td>
                  <td className={N}>{r.orders}{r.active > 0 && <span className="text-sub"> ({r.active} faol)</span>}</td>
                  <td className={cx(N, 'text-sub')}>{money(s.planned + s.invoices)}</td>
                  <td className={cx(N, s.to_reserve > 0 && 'font-semibold text-[#7c3aed]')}>{money(s.to_reserve)}</td>
                  <td className={N}>{money(s.held)}</td>
                  <td className={N}>{money(s.paid)}</td>
                  <td className={cx(N, 'font-semibold', s.debt > 0 ? 'text-bad' : s.debt < 0 ? 'text-ok' : '')}>{money(s.debt)}</td>
                </tr>
              );
            })}
            {rows.length === 0 && <tr><td colSpan={8} className="p-8 text-center text-sub">Texnik yo‘q. «Texnik qo‘shish» tugmasini bosing.</td></tr>}
          </tbody>
          {rows.length > 0 && (
            <tfoot><tr className="border-t-2 border-line font-semibold">
              <td className="px-3 py-2.5" colSpan={3}>Jami</td>
              <td className={cx(N, 'text-sub')}>{money(tot.planned)}</td><td className={N}>{money(tot.to_reserve)}</td>
              <td className={N}>{money(tot.held)}</td><td className={N}>{money(tot.paid)}</td><td className={N}>{money(tot.debt)}</td>
            </tr></tfoot>
          )}
        </table>
      </Card>
      <p className="m-0 text-xs text-sub">Ish yozilganda texnik narxi to‘liq qarz bo‘ladi. Bemor to‘lagan sari shunga mos pul «Ajratish kerak»ka tushadi — uni «Pul ajratish» bilan
        «Texnik puli» kassasiga o‘tkazasiz, to‘planganini «Ajratilgan pulni jo‘natish» bilan texnikka berasiz.</p>
      {add && <CounterpartyForm fixedType="technician" onClose={() => { setAdd(false); void q.refetch(); }} />}
    </div>
  );
}

interface Pay { id: string; moved_at: string; amount: number; note: string | null; box: string; by_name?: string | null; from_fund?: boolean }
interface Inv { id: string; inv_date: string; description: string; amount: number }
interface TechDetail { id: string; name: string; phone: string | null; note: string | null; orders: LabOrder[]; payments: Pay[]; reserves: Pay[]; invoices: Inv[]; sum: TechSum | null }
type Dlg = { kind: 'reserve' | 'send' | 'pay'; date: string; amt: string; note: string; box: string } | { kind: 'inv'; id?: string; date: string; amt: string; note: string };

export function TechProfile({ id, onBack }: { id: string; onBack: () => void }) {
  const { can, branch } = useOrg();
  const q = useQuery({ queryKey: ['lab', 'technician', id, branch.id], queryFn: () => http.get<TechDetail>(`/api/lab/technicians/${id}?branch_id=${branch.id}`) });
  const boxes = useList<Cashbox & { purpose?: string | null }>('cashboxes', { branch_id: branch.id, archived: false });
  const [dlg, setDlg] = useState<Dlg | null>(null);
  const [delInv, setDelInv] = useState<Inv | null>(null);
  const INV = { invalidate: ['lab', 'money_moves', 'cash', 'cashboxes', 'counterparty_invoices'] };
  const save = useAction(() => {
    const d = dlg!;
    const amount = Math.round(Number(d.amt) || 0);
    if (amount <= 0) throw new Error('Summani kiriting');
    const note = d.note.trim() || undefined;
    if (d.kind === 'inv') {
      const row = { branch_id: branch.id, counterparty_id: id, inv_date: d.date, description: note ?? 'Eski qarz', amount };
      return d.id ? db.update('counterparty_invoices', d.id, row) : db.insert('counterparty_invoices', row);
    }
    if (d.kind === 'reserve') return http.post(`/api/lab/technicians/${id}/reserve`, { branch_id: branch.id, from_cashbox_id: d.box || regular[0]?.id, amount, moved_at: movedAt(d.date), note });
    if (d.kind === 'send') return http.post(`/api/lab/technicians/${id}/send`, { branch_id: branch.id, amount, moved_at: movedAt(d.date), note });
    return db.insert('money_moves', { kind: 'expense', cashbox_id: d.box || regular[0]?.id, amount, counterparty_id: id, note: note ?? 'Texnikka to‘lov', moved_at: movedAt(d.date) });
  }, { ...INV, success: 'Saqlandi', onDone: () => setDlg(null) });
  const removeInv = useAction((x: Inv) => db.remove('counterparty_invoices', x.id), { ...INV, success: 'O‘chirildi', onDone: () => setDelInv(null) });

  const t = q.data;
  if (!t) return <PageLoader />;
  const regular = (boxes.data ?? []).filter((b) => !b.purpose);
  const s = t.sum ?? Z;
  const live = t.orders.filter((o) => o.status !== 'cancelled');
  const pct = (o: LabOrder) => (o.act_total ? Math.round(((o.act_paid ?? 0) * 100) / o.act_total) : 0);
  const edit = can('cashbox.edit', branch.id);
  const today = isoDate(new Date());
  const C = 'px-3 py-2';
  const H = 'h-9 px-3 text-left text-xs font-semibold whitespace-nowrap text-sub';
  const ROW = 'grid grid-cols-[100px_1fr_120px] gap-2 border-b border-line px-3 py-2 text-sm last:border-b-0';
  const cards: [string, number, string, string?][] = [
    ['Umumiy ish', s.planned + s.invoices, 'text-sub', s.invoices ? `buyurtmalar ${money(s.planned)} + hisob ${money(s.invoices)}` : 'buyurtmalarning texnik narxi'],
    ['Ajratish kerak', s.to_reserve, s.to_reserve > 0 ? 'text-[#7c3aed]' : 'text-fg', `bemorlar to‘lagan qismi: ${money(s.earned)}`],
    ['Ajratilgan', s.held, 'text-[#0369a1]', '«Texnik puli» kassasida'],
    ['Berilgan', s.paid, 'text-ok'],
    ['Qarz', s.debt, s.debt > 0 ? 'text-bad' : 'text-fg'],
  ];
  const head = dlg?.kind === 'reserve' ? 'Pul ajratish' : dlg?.kind === 'send' ? 'Ajratilgan pulni jo‘natish' : dlg?.kind === 'inv' ? (dlg.id ? 'Hisobni o‘zgartirish' : 'Hisob ochish') : 'Texnikka to‘lov (boshqa kassadan)';

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3 rounded-md border border-line bg-white px-4 py-3">
        <span className="grid h-12 w-12 place-items-center rounded-full bg-[#f3e8ff] text-[#7c3aed]"><UserRound size={26} /></span>
        <div className="flex flex-col"><h2 className="m-0 text-xl font-semibold">{t.name}</h2><span className="text-sm text-sub">Texnik{t.phone && ` · ${t.phone}`} · {branch.name} bo‘yicha</span></div>
        <span className="flex-1" />
        <TelegramLink cpId={id} />
        <Button size="sm" onClick={() => downloadXlsx(`${fileSafe(t.name)}.xlsx`, [
          { name: 'Buyurtmalar', bold: [0, 2, live.length + 3], rows: [[`${t.name} — buyurtmalar`], [], ['№', 'Sana', 'Bemor', 'Ish', 'Tish', 'Holat', 'Texnik narxi', 'Bemor to‘lagan %', 'Bemor to‘lagan qismi'],
            ...live.map((o) => [o.number, dmy(o.created_at), o.patient_name, o.work_name, o.tooth ?? '', LAB_STATUS[o.status].label, o.tech_amount, pct(o), o.earned]), ['Jami', '', '', '', '', '', s.planned, '', s.earned]] },
          { name: 'Ajratilgan', bold: [0, 2, t.reserves.length + 3], rows: [[`${t.name} — ajratilgan pul`], [], ['Sana', 'Qaysi kassadan', 'Izoh', 'Summa'], ...t.reserves.map((p) => [dmy(p.moved_at), p.box, p.note ?? '', p.amount]), ['Jami', '', '', s.reserved]] },
          { name: 'Berilgan', bold: [0, 2, t.payments.length + 3], rows: [[`${t.name} — berilgan pul`], [], ['Sana', 'Kassa', 'Izoh', 'Kim', 'Summa'], ...t.payments.map((p) => [dmy(p.moved_at), p.box, p.note ?? '', p.by_name ?? '', p.amount]), ['Jami', '', '', '', s.paid]] },
          { name: 'Hisoblar', bold: [0, 2, t.invoices.length + 3], rows: [[`${t.name} — qo‘lda ochilgan hisoblar`], [], ['Sana', 'Izoh', 'Summa'], ...t.invoices.map((i) => [dmy(i.inv_date), i.description, i.amount]), ['Jami', '', s.invoices]] },
          { name: 'Balans', bold: [0, 5], rows: [['Ko‘rsatkich', 'Summa'], ['Buyurtmalar (texnik narxi)', s.planned], ['Qo‘lda ochilgan hisoblar', s.invoices], ['Berilgan', s.paid], ['Qarz', s.debt], [],
            ['Bemorlar to‘lagan qismi', s.earned], ['Ajratish kerak', s.to_reserve], ['Ajratilgan (texnikka berilmagan)', s.held]] },
        ])}><Download size={14} /> Excel</Button>
        <button type="button" onClick={onBack} aria-label="Texniklar ro‘yxatiga qaytish" title="Ro‘yxatga qaytish" className="grid h-9 w-9 place-items-center rounded border border-line text-sub"><X size={16} /></button>
      </div>

      <div className="grid grid-cols-2 gap-2 md:grid-cols-5 md:gap-3">
        {cards.map(([l, v, tone, hint]) => (
          <Card key={l} className="flex flex-col gap-1 p-3 md:p-4"><span className="text-sm text-sub">{l}</span><b className={cx('text-xl tabular-nums', tone)}>{money(v)} so‘m</b>{hint && <span className="text-[11px] text-sub">{hint}</span>}</Card>
        ))}
      </div>

      {edit && (
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => setDlg({ kind: 'reserve', date: today, amt: String(s.to_reserve || ''), note: '', box: '' })}
            className="inline-flex h-10 items-center gap-1.5 rounded-[3px] bg-[#7c3aed] px-4 text-[15px] text-white"><ArrowDownToLine size={16} />Pul ajratish</button>
          <button type="button" disabled={s.held <= 0} onClick={() => setDlg({ kind: 'send', date: today, amt: String(s.held || ''), note: '', box: '' })}
            className="inline-flex h-10 items-center gap-1.5 rounded-[3px] bg-[#15803d] px-4 text-[15px] text-white disabled:opacity-40"><Send size={16} />Ajratilgan pulni jo‘natish</button>
          <button type="button" onClick={() => setDlg({ kind: 'inv', date: today, amt: '', note: '' })}
            className="inline-flex h-10 items-center gap-1.5 rounded-[3px] border border-line bg-white px-4 text-[15px]"><FilePlus2 size={16} />Hisob ochish</button>
          <button type="button" onClick={() => setDlg({ kind: 'pay', date: today, amt: '', note: '', box: '' })} title="Eski qarzni boshqa kassadan (masalan investitsiyadan) to‘lash"
            className="inline-flex h-10 items-center gap-1.5 rounded-[3px] border border-line bg-white px-4 text-[15px]"><Wallet size={16} />Texnikka to‘lov</button>
        </div>
      )}

      <Card className="overflow-x-auto">
        <div className="border-b border-line bg-muted px-3 py-2 text-sm font-semibold">Buyurtmalar</div>
        <table className="w-full border-collapse text-sm">
          <thead><tr>{['№', 'Sana', 'Bemor', 'Ish', 'Holat', 'Texnik narxi', 'Bemor to‘lagan', 'To‘langan qismi'].map((h, i) => <th key={h} className={cx(H, i >= 5 && 'text-right')}>{h}</th>)}</tr></thead>
          <tbody>
            {t.orders.map((o) => (
              <tr key={o.id} className={cx('border-t border-line', o.status === 'cancelled' && 'text-faint')}>
                <td className={cx(C, 'font-semibold')}>{o.number}</td>
                <td className={cx(C, 'whitespace-nowrap text-sub')}>{dmy(o.created_at)}</td>
                <td className={C}>{o.patient_name}</td>
                <td className={C}>{o.work_name}{o.tooth && <span className="text-sub"> · {o.tooth}</span>}</td>
                <td className={cx(C, 'whitespace-nowrap')}>{LAB_STATUS[o.status].label}</td>
                <td className={cx(C, 'text-right tabular-nums')}>{money(o.tech_amount)}</td>
                <td className={cx(C, 'text-right tabular-nums')}>
                  <span className="inline-flex items-center gap-2"><span className="h-1.5 w-14 overflow-hidden rounded-full bg-muted"><span className="block h-full bg-ok" style={{ width: `${pct(o)}%` }} /></span>{pct(o)}%</span>
                </td>
                <td className={cx(C, 'text-right font-semibold tabular-nums')}>{money(o.earned)}</td>
              </tr>
            ))}
            {t.orders.length === 0 && <tr><td colSpan={8} className="p-6 text-center text-sub">Buyurtma yo‘q</td></tr>}
          </tbody>
        </table>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="overflow-hidden">
          <div className="border-b border-line bg-muted px-3 py-2 text-sm font-semibold">Ajratilgan pul <span className="font-normal text-sub">· jami {money(s.reserved)}</span></div>
          {t.reserves.map((p) => <div key={p.id} className={ROW}><span className="text-sub">{dmy(p.moved_at)}</span><span>{p.box}{p.note && <span className="text-sub"> · {p.note}</span>}</span><span className="text-right tabular-nums">{money(p.amount)}</span></div>)}
          {t.reserves.length === 0 && <div className="px-3 py-4 text-center text-sm text-sub">Hali ajratilmagan</div>}
        </Card>
        <Card className="overflow-hidden">
          <div className="border-b border-line bg-muted px-3 py-2 text-sm font-semibold">Berilgan <span className="font-normal text-sub">· jami {money(s.paid)}</span></div>
          {t.payments.map((p) => <div key={p.id} className={ROW}><span className="text-sub">{dmy(p.moved_at)}</span><span>{p.from_fund ? 'Ajratilgan puldan' : p.box}{p.note && <span className="text-sub"> · {p.note}</span>}</span><span className="text-right tabular-nums">{money(p.amount)}</span></div>)}
          {t.payments.length === 0 && <div className="px-3 py-4 text-center text-sm text-sub">To‘lov yo‘q</div>}
        </Card>
      </div>

      <Card className="overflow-hidden">
        <div className="border-b border-line bg-muted px-3 py-2 text-sm font-semibold">Qo‘lda ochilgan hisoblar (eski qarz) <span className="font-normal text-sub">· jami {money(s.invoices)}</span></div>
        {t.invoices.map((i) => (
          <div key={i.id} className="grid grid-cols-[100px_1fr_120px_64px] items-center gap-2 border-b border-line px-3 py-2 text-sm last:border-b-0">
            <span className="text-sub">{dmy(i.inv_date)}</span><span>{i.description}</span><span className="text-right tabular-nums">{money(i.amount)}</span>
            {edit ? <span className="flex justify-end">
              <button type="button" onClick={() => setDlg({ kind: 'inv', id: i.id, date: i.inv_date, amt: String(i.amount), note: i.description })} aria-label="Hisobni o‘zgartirish" className="grid h-7 w-7 place-items-center rounded text-sub hover:bg-muted"><Pencil size={14} /></button>
              <button type="button" onClick={() => setDelInv(i)} aria-label="Hisobni o‘chirish" className="grid h-7 w-7 place-items-center rounded text-sub hover:text-bad"><Trash2 size={14} /></button>
            </span> : <span />}
          </div>
        ))}
        {t.invoices.length === 0 && <div className="px-3 py-4 text-center text-sm text-sub">Yo‘q. Eski qarzni «Hisob ochish» bilan yozing.</div>}
      </Card>

      {dlg && (
        <Modal open onClose={() => setDlg(null)} title={`${head} · ${t.name}`} width={480}
          footer={<><Button onClick={() => setDlg(null)}>Bekor qilish</Button><span className="flex-1" /><Button variant="primary" loading={save.isPending} disabled={!(Number(dlg.amt) > 0)} onClick={() => save.mutate(undefined)}>Saqlash</Button></>}>
          <div className="flex flex-col gap-3">
            <div className="rounded-lg bg-surface px-3 py-2 text-sm">
              {dlg.kind === 'reserve' && <>Ajratish kerak: <b className="text-[#7c3aed]">{money(s.to_reserve)} so‘m</b>. Pul tanlangan kassadan «Texnik puli» kassasiga o‘tadi.</>}
              {dlg.kind === 'send' && <>Ajratilgan: <b>{money(s.held)} so‘m</b>. Pul «Texnik puli» kassasidan texnikka beriladi, qarz kamayadi.</>}
              {dlg.kind === 'inv' && <>Eski qarzni yozing — u texnikning qarziga qo‘shiladi. Qarz: <b className="text-bad">{money(s.debt)} so‘m</b></>}
              {dlg.kind === 'pay' && <>Qarz: <b className={s.debt > 0 ? 'text-bad' : ''}>{money(s.debt)} so‘m</b>. Ajratilgan puldan emas — tanlangan kassadan to‘lanadi.</>}
            </div>
            <Field label="Sana *">{(fid) => <Input id={fid} type="date" value={dlg.date} onChange={(e) => setDlg({ ...dlg, date: e.target.value })} />}</Field>
            {(dlg.kind === 'reserve' || dlg.kind === 'pay') && (
              <Field label={dlg.kind === 'reserve' ? 'Qaysi kassadan' : 'Kassa'}>{(fid) => <Select id={fid} value={dlg.box} onChange={(e) => setDlg({ ...dlg, box: e.target.value })}>{regular.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select>}</Field>
            )}
            <Field label="Summa *">{(fid) => <Input id={fid} type="number" min={0} placeholder="so‘m" value={dlg.amt} onChange={(e) => setDlg({ ...dlg, amt: e.target.value })} />}</Field>
            <Field label="Izoh">{(fid) => <Input id={fid} value={dlg.note} placeholder={dlg.kind === 'inv' ? 'Eski qarz' : ''} onChange={(e) => setDlg({ ...dlg, note: e.target.value })} />}</Field>
          </div>
        </Modal>
      )}
      <Confirm open={!!delInv} danger yes="O‘chirish" loading={removeInv.isPending} onNo={() => setDelInv(null)} onYes={() => delInv && removeInv.mutate(delInv)}
        text={`«${delInv?.description}» hisobi (${money(delInv?.amount ?? 0)} so‘m) o‘chirilsinmi?`} />
    </div>
  );
}
