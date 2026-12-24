import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download, Link2, Plus, UserRound, Wallet, X } from 'lucide-react';
import { useOrg } from '@/lib/auth';
import { db, http } from '@/lib/api';
import { useAction, useList } from '@/lib/hooks';
import { dmy, dmyhm, isoDate, money, movedAt } from '@/lib/format';
import { downloadXlsx, fileSafe, type XCell } from '@/lib/xlsx';
import type { Cashbox } from '@/lib/types';
import { TelegramLink } from '@/components/TelegramLink';
import { PhotoWait } from '@/components/PhotoWait';
import { Button, Card, Field, Input, Modal, PageLoader, Select, cx } from '@/components/ui';

export type StaffKind = 'doctor' | 'assistant';
export interface LedgerRow {
  id: string; name: string; archived: boolean; member_user_id: string | null; member_name: string | null;
  old_balance: number; accrued: number; paid: number; debt: number; done_all: number; paid_all: number;
  wait: number; held: number;   // rasm kutayotgan ulush; held — qarzga ham qo'shilmagani
}
export interface Ledger { start: string; rows: LedgerRow[]; unlinked: { user_id: string; name: string; accrued: number }[] }
const KIND_LABEL: Record<StaffKind, { one: string; many: string }> = { doctor: { one: 'Shifokor', many: 'Shifokorlar' }, assistant: { one: 'Hamshira', many: 'Hamshiralar' } };

export function useLedger(kind: StaffKind, enabled = true) {
  const { branch } = useOrg();
  return useQuery({ queryKey: ['ledger', kind, branch.id], enabled, queryFn: () => http.get<Ledger>(`/api/staff-ledger?branch_id=${branch.id}&kind=${kind}`) });
}

/** Shifokorlar / Hamshiralar: eski qoldiq, hisoblangan (avtomatik), berilgan, qarz. */
export function StaffList({ kind, onOpen }: { kind: StaffKind; onOpen: (id: string) => void }) {
  const { branch, can } = useOrg();
  const q = useLedger(kind);
  const [arch, setArch] = useState(false);
  const mk = useAction((u: { user_id: string; name: string }) => db.insert<{ id: string }>('counterparties', { type: kind, name: u.name, member_user_id: u.user_id }),
    { invalidate: ['ledger', 'counterparties'], success: 'Kontragent yaratildi va xodimga bog‘landi' });
  if (!q.data) return <PageLoader />;
  const rows = q.data.rows.filter((r) => arch || !r.archived);
  const tot = rows.reduce((a, r) => ({ old: a.old + r.old_balance, acc: a.acc + r.accrued, paid: a.paid + r.paid, debt: a.debt + r.debt }), { old: 0, acc: 0, paid: 0, debt: 0 });
  const H = 'h-10 border-b border-line px-3 text-left text-xs font-semibold whitespace-nowrap text-sub';
  const N = 'px-3 py-2.5 text-right whitespace-nowrap tabular-nums';
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3 text-sm text-sub">
        <span>Hisoblangan — <b className="text-fg">{dmy(q.data.start)}</b> dan avtomatik ({kind === 'doctor' ? 'to‘lovlardagi ulush' : 'ishlagan kunlar: kunlik + obed'}). Undan oldingisi — eski qoldiq.</span>
        <label className="flex items-center gap-1.5"><input type="checkbox" checked={arch} onChange={(e) => setArch(e.target.checked)} /> Arxiv</label>
        <span className="ml-auto">{branch.name} bo‘yicha · jami qarz: <b className={tot.debt > 0 ? 'text-bad' : 'text-fg'}>{money(tot.debt)} so‘m</b></span>
      </div>
      <Card className="overflow-x-auto">
        <table className="w-full border-collapse text-sm">
          <thead><tr>
            <th className={H}>{KIND_LABEL[kind].one}</th><th className={H}>Dasturdagi xodim</th>
            <th className={cx(H, 'text-right')}>Eski qoldiq</th><th className={cx(H, 'text-right')}>Hisoblangan</th>
            <th className={cx(H, 'text-right')}>Berilgan</th><th className={cx(H, 'text-right')}>Qarz</th>
          </tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} onClick={() => onOpen(r.id)} className={cx('cursor-pointer border-t border-line hover:bg-surface', r.archived && 'text-faint')}>
                <td className="px-3 py-2.5"><span className="inline-flex items-center gap-1.5 font-medium text-primary"><UserRound size={14} />{r.name}</span>
                  {r.wait > 0 && <span className="block text-xs text-warn">📷 rasm kutilmoqda: {money(r.wait)}{r.held > 0 && ` (to‘xtatilgan ${money(r.held)})`}</span>}</td>
                <td className="px-3 py-2.5">{r.member_name ?? <span className="text-xs text-warn">bog‘lanmagan</span>}</td>
                <td className={cx(N, 'text-sub')}>{money(r.old_balance)}</td>
                <td className={N}>{money(r.accrued)}</td>
                <td className={N}>{money(r.paid)}</td>
                <td className={cx(N, 'font-semibold', r.debt > 0 ? 'text-bad' : r.debt < 0 ? 'text-ok' : '')}>{money(r.debt)}</td>
              </tr>
            ))}
            {rows.length === 0 && <tr><td colSpan={6} className="p-8 text-center text-sub">{KIND_LABEL[kind].many} yo‘q.</td></tr>}
          </tbody>
          {rows.length > 0 && (
            <tfoot><tr className="border-t-2 border-line font-semibold">
              <td className="px-3 py-2.5" colSpan={2}>Jami</td><td className={N}>{money(tot.old)}</td><td className={N}>{money(tot.acc)}</td><td className={N}>{money(tot.paid)}</td><td className={N}>{money(tot.debt)}</td>
            </tr></tfoot>
          )}
        </table>
      </Card>
      {q.data.unlinked.length > 0 && (
        <Card className="flex flex-col gap-2 border-[#fcd34d] bg-[#fffbeb] p-3 text-sm">
          <b>Hisob-kitobi bor, lekin kontragenti yo‘q xodimlar</b>
          <span className="text-xs text-sub">Kontragent yarating yoki mavjud kontragent kartasida «Dasturdagi xodim»ni tanlang — shunda hisoblangan pul unga yoziladi.</span>
          {q.data.unlinked.map((u) => (
            <div key={u.user_id} className="flex items-center gap-3 border-t border-[#fde68a] pt-2">
              <span className="flex-1">{u.name} · hisoblangan <b>{money(u.accrued)}</b></span>
              {can('cashbox.edit') && <Button size="sm" loading={mk.isPending} onClick={() => mk.mutate(u)}><Plus size={14} /> Kontragent yaratish</Button>}
            </div>
          ))}
        </Card>
      )}
    </div>
  );
}

interface Detail {
  id: string; name: string; type: StaffKind; member_user_id: string | null; member_name: string | null; start: string;
  lines: ({ id: string; at: string; kind: string; amount: number; who: string | null; box: string; works: string | null; base: string; share: number; wait?: number; held?: boolean } & { work_date?: string; daily_rate?: number; lunch?: number })[];
  payments: { id: string; moved_at: string; amount: number; note: string | null; box: string }[];
  invoices: { id: string; inv_date: string; description: string; amount: number }[];
}
const monthRange = (ym: string) => { const [y, m] = ym.split('-').map(Number); return { from: `${ym}-01`, to: isoDate(new Date(y!, m!, 0)) }; };

/** Shifokor / hamshira kartasi: oy bo'yicha hisoblangan va berilgan pul, jami qarz, pul berish. */
export function StaffProfile({ id = '', kind, onBack, mine }: { id?: string; kind: StaffKind; onBack?: () => void; mine?: boolean }) {
  const { branch, can: canDo, members } = useOrg();
  const can: typeof canDo = (p, b) => !mine && canDo(p, b);   // «Mening hisobim» — faqat ko'rish
  const [ym, setYm] = useState(() => isoDate(new Date()).slice(0, 7));
  const { from, to } = monthRange(ym);
  const led = useLedger(kind, !mine);
  const q = useQuery({ queryKey: ['ledger', 'detail', id, branch.id, from, to], enabled: !mine, queryFn: () => http.get<Detail>(`/api/staff-ledger/${id}?branch_id=${branch.id}&from=${from}&to=${to}`) });
  const own = useQuery({ queryKey: ['ledger', 'mine', branch.id, from, to], enabled: !!mine, queryFn: () => http.get<{ detail: Detail | null; sum: LedgerRow | null }>(`/api/my-ledger?branch_id=${branch.id}&from=${from}&to=${to}`) });
  const boxes = useList<Cashbox>('cashboxes', { branch_id: branch.id, archived: false });
  const [pay, setPay] = useState<{ date: string; amt: string; note: string; box: string } | null>(null);
  const save = useAction(() => {
    const amount = Math.round(Number(pay!.amt) || 0);
    if (amount <= 0) throw new Error('Summani kiriting');
    return db.insert('money_moves', { kind: 'expense', cashbox_id: pay!.box || boxes.data?.[0]?.id, amount, counterparty_id: id, note: pay!.note.trim() || 'Ish haqi', moved_at: movedAt(pay!.date) });
  }, { invalidate: ['ledger', 'money_moves', 'cash'], success: 'Pul berildi', onDone: () => setPay(null) });
  const link = useAction((uid: string) => db.update('counterparties', id, { member_user_id: uid || null }), { invalidate: ['ledger', 'counterparties'], success: 'Saqlandi' });
  const d = mine ? own.data?.detail : q.data;
  const sum = mine ? own.data?.sum : led.data?.rows.find((r) => r.id === id);
  if (own.data && !own.data.detail) return <Card className="p-6 text-sm text-sub">Sizga hali hisob ochilmagan. Klinika rahbaridan «Kontragentlar»da sizni xodim sifatida bog‘lashni so‘rang.</Card>;
  if (!d || !sum) return <PageLoader />;
  const isDoc = d.type === 'doctor';
  const mAcc = d.lines.reduce((a, l) => a + (isDoc ? Number(l.share) : Number(l.daily_rate) + Number(l.lunch)), 0) + d.invoices.filter((i) => i.inv_date >= d.start).reduce((a, i) => a + i.amount, 0);
  const mPaid = d.payments.reduce((a, p) => a + p.amount, 0);
  const H = 'h-9 px-3 text-left text-xs font-semibold whitespace-nowrap text-sub';
  const C = 'px-3 py-2';
  const signed = (l: Detail['lines'][number]) => (l.kind === 'refund' ? -l.amount : l.amount);
  const exportXls = () => {
    const head: XCell[] = isDoc ? ['Vaqt', 'Bemor', 'To‘lov usuli', 'To‘langan', 'Ish', 'Shifokorga'] : ['Sana', 'Kunlik', 'Obed', 'Jami'];
    const body: XCell[][] = isDoc ? d.lines.map((l) => [dmyhm(l.at), l.who ?? '', l.box, signed(l), (l.works ?? 'umumiy foiz') + (l.wait ? ` · rasm yo‘q: ${money(l.wait)}` : ''), Number(l.share)])
      : d.lines.map((l) => [dmy(l.work_date!), Number(l.daily_rate), Number(l.lunch), Number(l.daily_rate) + Number(l.lunch)]);
    downloadXlsx(`${fileSafe(d.name)}_${ym}.xlsx`, [
      { name: 'Hisoblangan', rows: [[`${d.name} — ${ym}`], [], head, ...body, head.map((_, i) => (i === 0 ? 'Jami' : i === head.length - 1 ? mAcc : ''))], bold: [0, 2, body.length + 3] },
      { name: 'Berilgan', rows: [['Sana', 'Kassa', 'Izoh', 'Summa'], ...d.payments.map((p) => [dmy(p.moved_at), p.box, p.note ?? '', p.amount]), ['Jami', '', '', mPaid]], bold: [0, d.payments.length + 1] },
      { name: 'Balans', rows: [['Ko‘rsatkich', 'Summa'], ['Eski qoldiq', sum.old_balance], ['Hisoblangan (jami)', sum.accrued], ['Berilgan (jami)', sum.paid], ['Qarz', sum.debt]], bold: [0, 4] },
    ]);
  };
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3 rounded-md border border-line bg-white px-4 py-3">
        <span className="grid h-12 w-12 place-items-center rounded-full bg-[#ede9fe] text-[#6d28d9]"><UserRound size={26} /></span>
        <div className="flex flex-col"><h2 className="m-0 text-xl font-semibold">{d.name}</h2><span className="text-sm text-sub">{KIND_LABEL[kind].one} · {branch.name} bo‘yicha</span></div>
        <span className="flex-1" />
        {can('cashbox.edit') && (
          <label className="flex items-center gap-1.5 text-sm"><Link2 size={15} className="text-sub" />
            <select aria-label="Dasturdagi xodim" value={d.member_user_id ?? ''} onChange={(e) => link.mutate(e.target.value)} className="h-9 rounded-lg border border-line bg-white px-2 text-sm">
              <option value="">— xodim tanlanmagan —</option>
              {members.filter((x) => x.is_active || x.user_id === d.member_user_id).map((x) => <option key={x.user_id} value={x.user_id}>{x.full_name}</option>)}
            </select>
          </label>
        )}
        {!mine && <TelegramLink cpId={id} />}
        <Button size="sm" onClick={exportXls}><Download size={14} /> Excel</Button>
        {onBack && <button type="button" onClick={onBack} aria-label="Ro‘yxatga qaytish" className="grid h-9 w-9 place-items-center rounded border border-line text-sub"><X size={16} /></button>}
      </div>
      {!d.member_user_id && <div className="rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn">Dasturdagi xodim tanlanmagan — avtomatik hisob yozilmaydi. Yuqoridan xodimni tanlang.</div>}

      {isDoc && d.member_user_id && <PhotoWait userId={d.member_user_id} mine={mine} />}

      <div className="grid grid-cols-2 gap-2 md:grid-cols-4 md:gap-3">
        {([['Eski qoldiq', sum.old_balance, 'text-sub', `${dmy(d.start)} gacha`], ['Hisoblangan', sum.accrued, 'text-fg', `${dmy(d.start)} dan`], ['Berilgan', sum.paid, 'text-ok', `${dmy(d.start)} dan`], [mine ? 'Klinika sizga qarz' : 'Qarz', sum.debt, sum.debt > 0 ? 'text-bad' : 'text-fg', 'hozir']] as const).map(([l, v, tone, hint]) => (
          <Card key={l} className="flex flex-col gap-1 p-3 md:p-4"><span className="text-sm text-sub">{l} <span className="text-xs">· {hint}</span></span><b className={cx('text-xl tabular-nums', tone)}>{money(v)} so‘m</b></Card>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        {can('cashbox.edit', branch.id) && (
          <button type="button" onClick={() => setPay({ date: isoDate(new Date()), amt: String(Math.max(0, sum.debt) || ''), note: '', box: '' })}
            className="inline-flex h-10 items-center gap-1.5 rounded-[3px] bg-[#15803d] px-4 text-[15px] text-white"><Wallet size={16} />Pul berish</button>
        )}
        <span className="flex-1" />
        <label className="flex items-center gap-2 text-sm">Oy <input type="month" aria-label="Oy" value={ym} onChange={(e) => e.target.value && setYm(e.target.value)} className="h-9 rounded-lg border border-line bg-white px-2 text-sm" /></label>
        <span className="text-sm text-sub">shu oy: hisoblangan <b className="text-fg">{money(mAcc)}</b> · berilgan <b className="text-fg">{money(mPaid)}</b></span>
      </div>

      <Card className="overflow-x-auto">
        <div className="border-b border-line bg-muted px-3 py-2 text-sm font-semibold">Hisoblangan — {isDoc ? 'har bir to‘lovdan' : 'ishlagan kunlar'}</div>
        <table className="w-full border-collapse text-sm">
          <thead><tr>{(isDoc ? ['Vaqt', 'Bemor', 'To‘langan', 'Ish (ulush)', 'Shifokorga'] : ['Sana', 'Kunlik', 'Obed', 'Jami']).map((h, i) => <th key={h} className={cx(H, i >= (isDoc ? 2 : 1) && h !== 'Ish (ulush)' && 'text-right')}>{h}</th>)}</tr></thead>
          <tbody>
            {d.lines.map((l) => isDoc ? (
              <tr key={l.id} className="border-t border-line">
                <td className={cx(C, 'whitespace-nowrap text-sub')}>{dmyhm(l.at)}</td><td className={C}>{l.who ?? '—'}</td>
                <td className={cx(C, 'text-right tabular-nums', l.kind === 'refund' && 'text-bad')}>{money(signed(l))}</td>
                <td className={cx(C, 'text-[13px]', l.base === 'default' && 'text-sub')}>{l.base === 'default' ? 'umumiy foiz' : l.works}</td>
                <td className={cx(C, 'text-right font-semibold tabular-nums text-[#5b21b6]')}>{money(l.share)}
                  {!!l.wait && <span className="block text-xs font-normal text-warn">{mine ? `📷 rasm yuklansa +${money(l.wait)}` : `📷 rasm yo‘q${l.held ? `, to‘xtatildi ${money(l.wait)}` : ''}`}</span>}</td>
              </tr>
            ) : (
              <tr key={l.id} className="border-t border-line">
                <td className={C}>{dmy(l.work_date!)}</td><td className={cx(C, 'text-right tabular-nums')}>{money(l.daily_rate)}</td>
                <td className={cx(C, 'text-right tabular-nums')}>{money(l.lunch)}</td><td className={cx(C, 'text-right font-semibold tabular-nums')}>{money(Number(l.daily_rate) + Number(l.lunch))}</td>
              </tr>
            ))}
            {d.lines.length === 0 && <tr><td colSpan={5} className="p-6 text-center text-sub">Bu oyda hisob yo‘q{ym < d.start.slice(0, 7) ? ` (avtomatik hisob ${dmy(d.start)} dan boshlanadi)` : ''}</td></tr>}
          </tbody>
        </table>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="overflow-hidden">
          <div className="border-b border-line bg-muted px-3 py-2 text-sm font-semibold">Berilgan pul</div>
          {d.payments.map((p) => (
            <div key={p.id} className="grid grid-cols-[100px_1fr_120px] gap-2 border-b border-line px-3 py-2 text-sm last:border-b-0">
              <span className="text-sub">{dmy(p.moved_at)}</span><span>{p.box}{p.note && <span className="text-sub"> · {p.note}</span>}</span><span className="text-right tabular-nums">{money(p.amount)}</span>
            </div>
          ))}
          {d.payments.length === 0 && <div className="px-3 py-4 text-center text-sm text-sub">Bu oyda pul berilmagan</div>}
        </Card>
        {d.invoices.length > 0 && (
          <Card className="overflow-hidden">
            <div className="border-b border-line bg-muted px-3 py-2 text-sm font-semibold">Qo‘lda kiritilgan hisoblar</div>
            {d.invoices.map((i) => (
              <div key={i.id} className="grid grid-cols-[100px_1fr_120px] gap-2 border-b border-line px-3 py-2 text-sm last:border-b-0">
                <span className="text-sub">{dmy(i.inv_date)}</span><span>{i.description || '—'}{i.inv_date < d.start && <span className="text-xs text-sub"> · eski</span>}</span><span className="text-right tabular-nums">{money(i.amount)}</span>
              </div>
            ))}
          </Card>
        )}
      </div>

      {pay && (
        <Modal open onClose={() => setPay(null)} title={`Pul berish · ${d.name}`} width={480}
          footer={<><Button onClick={() => setPay(null)}>Bekor qilish</Button><span className="flex-1" /><Button variant="primary" loading={save.isPending} disabled={!(Number(pay.amt) > 0)} onClick={() => save.mutate(undefined)}>Saqlash</Button></>}>
          <div className="flex flex-col gap-3">
            <div className="rounded-lg bg-surface px-3 py-2 text-sm">Qarz: <b className={sum.debt > 0 ? 'text-bad' : ''}>{money(sum.debt)} so‘m</b></div>
            <Field label="Sana *">{(fid) => <Input id={fid} type="date" value={pay.date} onChange={(e) => setPay({ ...pay, date: e.target.value })} />}</Field>
            <Field label="Kassa">{(fid) => <Select id={fid} value={pay.box} onChange={(e) => setPay({ ...pay, box: e.target.value })}>{(boxes.data ?? []).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select>}</Field>
            <Field label="Summa *">{(fid) => <Input id={fid} type="number" min={0} placeholder="so‘m" value={pay.amt} onChange={(e) => setPay({ ...pay, amt: e.target.value })} />}</Field>
            <Field label="Izoh">{(fid) => <Input id={fid} placeholder="Masalan: noyabr oyligi" value={pay.note} onChange={(e) => setPay({ ...pay, note: e.target.value })} />}</Field>
          </div>
        </Modal>
      )}
    </div>
  );
}
