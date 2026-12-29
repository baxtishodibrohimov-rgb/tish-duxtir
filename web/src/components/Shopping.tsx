import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ShoppingCart, X } from 'lucide-react';
import { useAuth } from '@/lib/auth';
import { http } from '@/lib/api';
import { useAction } from '@/lib/hooks';
import { dmy } from '@/lib/format';
import { cx } from './ui';

type Kind = 'buy' | 'task';
interface Item { id: string; kind: Kind; name: string; qty: string | null; assigned_to: string | null; created_by: string | null; created_at: string; bought_at: string | null; bought_by: string | null }
const T: Record<Kind, { tab: string; todo: string; done: string; section: string; empty: string; hint: string }> = {
  buy: { tab: 'Olish kerak', todo: 'Olinmadi', done: 'Olindi', section: 'Olindi — oxirgi 7 kun', empty: 'Hozircha hech narsa kerak emas', hint: 'Nima kerak? Masalan: qaychi' },
  task: { tab: 'Ishlar', todo: 'Qilinmadi', done: 'Qilindi', section: 'Qilindi — oxirgi 7 kun', empty: 'Hozircha ish yo‘q', hint: 'Nima qilish kerak?' },
};

/** Tepadagi savatcha: joriy filial uchun «Olish kerak» (xarid) va «Ishlar» (xodimlar bir-biriga yozadi). Holat tugmasi bosilsa, yozuv keyingi bo'limga o'tadi. */
export function Shopping({ open, onToggle, pop, count: Count }: { open: boolean; onToggle: () => void; pop: string; count: (p: { n: number; tone: string }) => React.ReactNode }) {
  const { branch, me, members, can, memberName } = useAuth();
  const q = useQuery({ queryKey: ['shopping', branch!.id], refetchInterval: 60_000, queryFn: () => http.get<Item[]>(`/api/shopping?branch_id=${branch!.id}`) });
  const [kind, setKind] = useState<Kind>('buy');
  const [name, setName] = useState('');
  const [qty, setQty] = useState('');
  const [to, setTo] = useState('');
  const inv = { invalidate: ['shopping'] };
  const add = useAction(() => http.post('/api/shopping', { branch_id: branch!.id, kind, name: name.trim(), qty: qty.trim() || null, assigned_to: kind === 'task' && to ? to : null }),
    { ...inv, onDone: () => { setName(''); setQty(''); setTo(''); } });
  const mark = useAction((x: Item) => http.patch(`/api/shopping/${x.id}`, { bought: !x.bought_at }), inv);
  const del = useAction((id: string) => http.del(`/api/shopping/${id}`), inv);
  const rows = q.data ?? [], t = T[kind];
  const todo = (k: Kind) => rows.filter((x) => x.kind === k && !x.bought_at);
  const need = todo(kind), done = rows.filter((x) => x.kind === kind && x.bought_at);
  const staff = members.filter((m) => m.is_active && (m.role === 'owner' || m.all_branches || m.branch_ids.includes(branch!.id)));
  const line = (x: Item) => (
    <div key={x.id} className="flex items-start gap-2 border-t border-muted py-2">
      <span className="flex min-w-0 flex-1 flex-col gap-px">
        <span className={cx('text-sm break-words whitespace-pre-wrap', x.bought_at ? 'text-faint line-through' : 'text-fg')}>{x.name}{x.qty && <b className="font-semibold"> — {x.qty}</b>}</span>
        <span className="text-xs text-sub">
          {x.bought_at ? `${t.done}: ${memberName(x.bought_by)} · ${dmy(x.bought_at)}` : <>{memberName(x.created_by)}{x.assigned_to && <> → <b className="font-semibold text-fg">{x.assigned_to === me?.user_id ? 'Sizga' : memberName(x.assigned_to)}</b></>} · {dmy(x.created_at)}</>}
        </span>
      </span>
      <button type="button" disabled={mark.isPending} onClick={() => mark.mutate(x)} aria-label={`${x.name}: ${x.bought_at ? t.done : t.todo}`} title={x.bought_at ? `«${t.todo}»ga qaytarish` : `«${t.done}» deb belgilash`}
        className={cx('h-9 flex-none rounded-lg px-2.5 text-[13px] font-medium whitespace-nowrap md:h-8', x.bought_at ? 'bg-ok-soft text-[#166534]' : 'bg-warn-soft text-warn')}>{x.bought_at ? t.done : t.todo}</button>
      {(x.created_by === me?.user_id || can('warehouse.edit', branch!.id)) && (
        <button type="button" disabled={del.isPending} onClick={() => del.mutate(x.id)} aria-label={`${x.name}: o‘chirish`} title="Ro‘yxatdan o‘chirish"
          className="grid h-9 w-8 flex-none place-items-center rounded-md text-faint hover:bg-muted md:h-8"><X size={14} /></button>
      )}
    </div>
  );
  const FI = 'h-9 min-w-0 rounded-lg border border-line bg-white px-2 text-[13px]';
  return (
    <>
      <button type="button" onClick={onToggle} aria-haspopup="dialog" aria-expanded={open} aria-label="Olish kerak va ishlar" title="Olish kerak va ishlar"
        className={cx('relative grid h-10 w-10 md:h-[30px] md:w-[30px] place-items-center rounded-full text-sub hover:bg-muted hover:text-fg', open && 'bg-muted text-fg')}>
        <ShoppingCart size={18} />
        <Count n={todo('buy').length + todo('task').length} tone="bg-primary" />
      </button>
      {open && (
        <div role="dialog" aria-label="Olish kerak va ishlar" className={pop}>
          <div className="flex items-center gap-2">
            <div role="tablist" className="flex rounded-lg bg-muted p-[3px]">
              {(['buy', 'task'] as const).map((k) => (
                <button key={k} type="button" role="tab" aria-selected={kind === k} onClick={() => setKind(k)}
                  className={cx('h-8 rounded-md px-2.5 text-[13px]', kind === k ? 'bg-white font-semibold shadow-sm' : 'text-sub')}>{T[k].tab}{todo(k).length > 0 && ` · ${todo(k).length}`}</button>
              ))}
            </div>
            <span className="min-w-0 flex-1 truncate text-right text-xs text-sub">{branch!.name}</span>
          </div>
          <form className="flex flex-wrap gap-1.5" onSubmit={(e) => { e.preventDefault(); if (name.trim() && !add.isPending) add.mutate(undefined); }}>
            <input aria-label={kind === 'buy' ? 'Nima kerak' : 'Nima qilish kerak'} placeholder={t.hint} maxLength={kind === 'buy' ? 200 : 500} value={name} onChange={(e) => setName(e.target.value)} className={cx(FI, 'flex-1', kind === 'task' && 'basis-full')} />
            {kind === 'buy'
              ? <input aria-label="Miqdori" placeholder="2 ta" maxLength={50} value={qty} onChange={(e) => setQty(e.target.value)} className={cx(FI, 'w-[68px]')} />
              : <select aria-label="Kimga" value={to} onChange={(e) => setTo(e.target.value)} className={cx(FI, 'flex-1')}>
                  <option value="">Hammaga</option>
                  {staff.map((m) => <option key={m.user_id} value={m.user_id}>{m.full_name}</option>)}
                </select>}
            <button type="submit" disabled={!name.trim() || add.isPending} className="h-9 rounded-lg bg-primary px-2.5 text-[13px] font-medium text-white disabled:opacity-50">Qo‘shish</button>
          </form>
          <div className="flex max-h-[55vh] flex-col overflow-y-auto">
            {need.map(line)}
            {!q.isLoading && need.length === 0 && <span className="py-2 text-[13px] text-sub">{t.empty}</span>}
            {done.length > 0 && <span className="border-t border-line pt-2 text-xs font-semibold text-sub">{t.section}</span>}
            {done.map(line)}
          </div>
        </div>
      )}
    </>
  );
}
