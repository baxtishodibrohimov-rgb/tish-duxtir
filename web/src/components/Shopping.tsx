import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ShoppingCart, X } from 'lucide-react';
import { useAuth } from '@/lib/auth';
import { http } from '@/lib/api';
import { useAction } from '@/lib/hooks';
import { dmy } from '@/lib/format';
import { cx } from './ui';

interface Item { id: string; name: string; qty: string | null; created_by: string | null; created_at: string; bought_at: string | null; bought_by: string | null }

/** «Olish kerak»: joriy filial uchun sotib olinadigan narsalar. Har kim yozadi, olingach belgilanadi. */
export function Shopping({ open, onToggle, pop, count: Count }: { open: boolean; onToggle: () => void; pop: string; count: (p: { n: number; tone: string }) => React.ReactNode }) {
  const { branch, me, can, memberName } = useAuth();
  const q = useQuery({ queryKey: ['shopping', branch!.id], refetchInterval: 60_000, queryFn: () => http.get<Item[]>(`/api/shopping?branch_id=${branch!.id}`) });
  const [name, setName] = useState('');
  const [qty, setQty] = useState('');
  const inv = { invalidate: ['shopping'] };
  const add = useAction(() => http.post('/api/shopping', { branch_id: branch!.id, name: name.trim(), qty: qty.trim() || null }), { ...inv, onDone: () => { setName(''); setQty(''); } });
  const mark = useAction((x: Item) => http.patch(`/api/shopping/${x.id}`, { bought: !x.bought_at }), inv);
  const del = useAction((id: string) => http.del(`/api/shopping/${id}`), inv);
  const rows = q.data ?? [];
  const need = rows.filter((x) => !x.bought_at), done = rows.filter((x) => x.bought_at);
  const line = (x: Item) => (
    <div key={x.id} className="flex items-start gap-2 border-t border-muted py-1">
      <label className="flex min-h-9 min-w-0 flex-1 cursor-pointer items-start gap-2.5 py-1">
        <input type="checkbox" checked={!!x.bought_at} disabled={mark.isPending} onChange={() => mark.mutate(x)} aria-label={`${x.name}: olindi`} className="mt-[3px] h-4 w-4 flex-none" />
        <span className="flex min-w-0 flex-col gap-px">
          <span className={cx('text-sm break-words', x.bought_at ? 'text-faint line-through' : 'text-fg')}>{x.name}{x.qty && <b className="font-semibold"> — {x.qty}</b>}</span>
          <span className="text-xs text-sub">{x.bought_at ? `Olindi: ${memberName(x.bought_by)} · ${dmy(x.bought_at)}` : `${memberName(x.created_by)} · ${dmy(x.created_at)}`}</span>
        </span>
      </label>
      {(x.created_by === me?.user_id || can('warehouse.edit', branch!.id)) && (
        <button type="button" disabled={del.isPending} onClick={() => del.mutate(x.id)} aria-label={`${x.name}: o‘chirish`} title="Ro‘yxatdan o‘chirish"
          className="grid h-9 w-9 flex-none place-items-center rounded-md text-faint hover:bg-muted"><X size={14} /></button>
      )}
    </div>
  );
  const FI = 'h-9 min-w-0 rounded-lg border border-line bg-white px-2 text-[13px]';
  return (
    <>
      <button type="button" onClick={onToggle} aria-haspopup="dialog" aria-expanded={open} aria-label="Olish kerak" title="Olish kerak — klinika uchun sotib olinadigan narsalar"
        className={cx('relative grid h-10 w-10 md:h-[30px] md:w-[30px] place-items-center rounded-full text-sub hover:bg-muted hover:text-fg', open && 'bg-muted text-fg')}>
        <ShoppingCart size={18} />
        <Count n={need.length} tone="bg-primary" />
      </button>
      {open && (
        <div role="dialog" aria-label="Olish kerak" className={pop}>
          <div className="flex items-center justify-between gap-3"><b className="text-sm font-semibold">Olish kerak</b><span className="truncate text-xs text-sub">{branch!.name}</span></div>
          <form className="flex gap-1.5" onSubmit={(e) => { e.preventDefault(); if (name.trim() && !add.isPending) add.mutate(undefined); }}>
            <input aria-label="Nima kerak" placeholder="Nima kerak? Masalan: qaychi" maxLength={200} value={name} onChange={(e) => setName(e.target.value)} className={cx(FI, 'flex-1')} />
            <input aria-label="Miqdori" placeholder="2 ta" maxLength={50} value={qty} onChange={(e) => setQty(e.target.value)} className={cx(FI, 'w-[68px]')} />
            <button type="submit" disabled={!name.trim() || add.isPending} className="h-9 rounded-lg bg-primary px-2.5 text-[13px] font-medium text-white disabled:opacity-50">Qo‘shish</button>
          </form>
          <div className="flex max-h-[55vh] flex-col overflow-y-auto">
            {need.map(line)}
            {!q.isLoading && need.length === 0 && <span className="py-2 text-[13px] text-sub">Hozircha hech narsa kerak emas</span>}
            {done.length > 0 && <span className="border-t border-line pt-2 text-xs font-semibold text-sub">Oxirgi 7 kunda olingan</span>}
            {done.map(line)}
          </div>
        </div>
      )}
    </>
  );
}
