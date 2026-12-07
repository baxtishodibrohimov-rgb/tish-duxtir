import { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, FolderPlus, Pencil, Plus, Search, Trash2 } from 'lucide-react';
import { db } from '@/lib/api';
import { useAction, useList, byId } from '@/lib/hooks';
import { useOrg } from '@/lib/auth';
import { fold, qty as fq } from '@/lib/format';
import type { Brand, MatGroup, MatGroupItem, Product } from '@/lib/types';
import { ProductThumb } from '@/components/ProductThumb';
import { Card, Confirm, Empty, cx } from '@/components/ui';

const INV = { invalidate: ['mat_groups', 'mat_group_items'] };

/**
 * Ombor → Sozlamalar → Material guruhlari (Gigiyena, Anesteziya, ...).
 * Bir material bir nechta guruhda bo'la oladi. Bajarilgan ish sozlamasida «Ombor guruhidan qo'shish» orqali ishlatiladi.
 */
export function MatGroups() {
  const { can } = useOrg();
  const admin = can('warehouse.admin');
  const groups = useList<MatGroup>('mat_groups');
  const items = useList<MatGroupItem>('mat_group_items');
  const products = useList<Product>('products', { archived: false });
  const brands = useList<Brand>('brands');
  const [cur, setCur] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [ren, setRen] = useState<{ id: string; name: string } | null>(null);
  const [del, setDel] = useState<MatGroup | null>(null);
  const [q, setQ] = useState('');
  const gs = (groups.data ?? []).slice().sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));
  const g = gs.find((x) => x.id === cur) ?? gs[0];
  const pm = byId(products.data ?? []), bm = byId(brands.data ?? []);
  const list = (items.data ?? []).filter((i) => i.mat_group_id === g?.id).sort((a, b) => a.position - b.position);
  const count = (id: string) => (items.data ?? []).filter((i) => i.mat_group_id === id).length;
  const found = useMemo(() => {
    const words = fold(q.trim()).split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    return (products.data ?? []).filter((p) => !list.some((i) => i.product_id === p.id)
      && words.every((w) => fold(`${p.name} ${bm.get(p.brand_id ?? '')?.name ?? ''} ${p.sku ?? ''}`).includes(w))).slice(0, 30);
  }, [q, products.data, list, bm]);

  const add = useAction(() => db.insert<MatGroup>('mat_groups', { name: name.trim(), position: gs.length ? Math.max(...gs.map((x) => x.position)) + 1 : 0 }),
    { ...INV, onDone: (r) => { setName(''); setCur(r.id); } });
  const rename = useAction((r: { id: string; name: string }) => db.update('mat_groups', r.id, { name: r.name }), { ...INV, onDone: () => setRen(null) });
  const remove = useAction((x: MatGroup) => db.remove('mat_groups', x.id), { ...INV, success: 'Guruh o‘chirildi', onDone: () => { setDel(null); setCur(null); } });
  const move = useAction(async ({ i, dir }: { i: number; dir: -1 | 1 }) => {
    const a = gs[i]!, b = gs[i + dir]!;
    await db.update('mat_groups', a.id, { position: b.position === a.position ? a.position + dir : b.position });
    await db.update('mat_groups', b.id, { position: a.position });
  }, INV);
  const addItem = useAction((pid: string) => db.insert('mat_group_items', { mat_group_id: g!.id, product_id: pid, qty: 1, position: list.length ? Math.max(...list.map((i) => i.position)) + 1 : 0 }), INV);
  const setQty = useAction(({ id, qty }: { id: string; qty: number }) => db.update('mat_group_items', id, { qty }), INV);
  const delItem = useAction((id: string) => db.remove('mat_group_items', id), INV);

  return (
    <div className="grid items-start gap-4 md:grid-cols-[280px_1fr]">
      <Card className="flex flex-col overflow-hidden">
        <div className="border-b border-line bg-muted px-3 py-2 text-sm font-semibold">Guruhlar</div>
        {gs.length === 0 && <div className="p-4 text-sm text-sub">Hali guruh yo‘q</div>}
        {gs.map((x, i) => (
          <div key={x.id} className={cx('flex items-center gap-1 border-b border-line px-2 py-1.5 text-sm', x.id === g?.id && 'bg-primary-soft')}>
            {ren?.id === x.id ? (
              <form className="flex-1" onSubmit={(e) => { e.preventDefault(); if (ren.name.trim()) rename.mutate({ id: x.id, name: ren.name.trim() }); }}>
                <input autoFocus aria-label="Guruh nomi" value={ren.name} onChange={(e) => setRen({ id: x.id, name: e.target.value })} onBlur={() => setRen(null)} className="h-8 w-full rounded-md border border-primary px-2 text-sm" />
              </form>
            ) : (
              <button type="button" onClick={() => setCur(x.id)} className="flex-1 py-1 text-left font-medium">{x.name} <span className="font-normal text-sub">· {count(x.id)}</span></button>
            )}
            {admin && <>
              <button type="button" disabled={i === 0} onClick={() => move.mutate({ i, dir: -1 })} aria-label={`${x.name}: yuqoriga`} className="grid h-7 w-7 place-items-center rounded text-sub disabled:opacity-30"><ArrowUp size={14} /></button>
              <button type="button" disabled={i === gs.length - 1} onClick={() => move.mutate({ i, dir: 1 })} aria-label={`${x.name}: pastga`} className="grid h-7 w-7 place-items-center rounded text-sub disabled:opacity-30"><ArrowDown size={14} /></button>
              <button type="button" onClick={() => setRen({ id: x.id, name: x.name })} aria-label={`${x.name}: nomini o‘zgartirish`} className="grid h-7 w-7 place-items-center rounded text-sub"><Pencil size={14} /></button>
              <button type="button" onClick={() => setDel(x)} aria-label={`${x.name}: o‘chirish`} className="grid h-7 w-7 place-items-center rounded text-sub hover:text-bad"><Trash2 size={14} /></button>
            </>}
          </div>
        ))}
        {admin && (
          <form className="flex gap-1.5 p-2" onSubmit={(e) => { e.preventDefault(); if (name.trim()) add.mutate(undefined); }}>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Yangi guruh, masalan: Gigiyena" aria-label="Yangi guruh nomi" className="h-9 min-w-0 flex-1 rounded-md border border-line px-2.5 text-sm" />
            <button type="submit" disabled={!name.trim() || add.isPending} className="inline-flex h-9 items-center gap-1 rounded-md bg-primary px-3 text-sm font-medium text-white disabled:opacity-50"><FolderPlus size={15} /></button>
          </form>
        )}
      </Card>

      <Card className="flex flex-col overflow-hidden">
        {!g ? <Empty>Chapda guruh yarating — masalan «Gigiyena», «Anesteziya», «Izolyatsiya»</Empty> : <>
          <div className="border-b border-line bg-muted px-3 py-2 text-sm font-semibold">{g.name} <span className="font-normal text-sub">· {list.length} ta material</span></div>
          {list.length === 0 && <div className="p-4 text-sm text-sub">Guruh bo‘sh — quyidan material qo‘shing.</div>}
          {list.map((i) => {
            const p = pm.get(i.product_id);
            return (
              <div key={i.id} className="flex flex-wrap items-center gap-2.5 border-b border-line px-3 py-1.5">
                <ProductThumb id={i.product_id} path={p?.image_path} size={34} />
                <span className="flex-[1_1_160px] text-sm">{p?.name ?? '—'}{p?.brand_id && <span className="text-xs text-sub"> · {bm.get(p.brand_id)?.name}</span>}</span>
                {admin ? (
                  <span className="inline-flex items-center overflow-hidden rounded-lg border border-line" title="Odatiy miqdor">
                    <button type="button" onClick={() => setQty.mutate({ id: i.id, qty: Math.max(i.qty % 1 ? i.qty / 2 : 1, i.qty - 1) })} aria-label="Kamaytirish" className="h-8 w-8 bg-surface">−</button>
                    <span className="min-w-[72px] text-center text-sm font-semibold tabular-nums">{fq(i.qty)} {p?.unit}</span>
                    <button type="button" onClick={() => setQty.mutate({ id: i.id, qty: i.qty + 1 })} aria-label="Ko‘paytirish" className="h-8 w-8 bg-surface">+</button>
                  </span>
                ) : <span className="text-sm tabular-nums">{fq(i.qty)} {p?.unit}</span>}
                {admin && <button type="button" onClick={() => delItem.mutate(i.id)} aria-label="Guruhdan chiqarish" className="grid h-8 w-8 place-items-center rounded-md text-[#b91c1c]"><Trash2 size={15} /></button>}
              </div>
            );
          })}
          {admin && (
            <div className="flex flex-col">
              <div className="flex items-center gap-2 border-b border-line p-2">
                <Search size={16} className="ml-1 text-sub" />
                <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={`«${g.name}»ga material qo‘shish: nomi, brendi yoki artikuli…`} aria-label="Material qidirish" className="h-9 flex-1 text-sm outline-none" />
              </div>
              {found.map((p) => (
                <button key={p.id} type="button" onClick={() => addItem.mutate(p.id)} className="flex items-center gap-2.5 border-b border-line px-3 py-1.5 text-left hover:bg-primary-soft">
                  <ProductThumb id={p.id} path={p.image_path} size={30} />
                  <span className="min-w-0 flex-1 text-sm">{p.name} <span className="text-xs text-sub">{[bm.get(p.brand_id ?? '')?.name, p.unit].filter(Boolean).join(' · ')}</span></span>
                  <Plus size={16} className="text-primary" />
                </button>
              ))}
              {q.trim() && found.length === 0 && <div className="p-3 text-sm text-sub">Topilmadi (yoki allaqachon guruhda)</div>}
            </div>
          )}
        </>}
      </Card>
      <p className="m-0 text-xs text-sub md:col-span-2">Guruhlar bir marta shu yerda tuziladi. Sozlamalar → Bajarilgan ishlar → ish materiallarida «Ombor guruhidan qo‘shish» bilan guruhni tanlab, ichidan keraklilarini ishga qo‘shasiz.
        Bir material bir nechta guruhda bo‘lishi mumkin.</p>
      <Confirm open={!!del} danger yes="O‘chirish" loading={remove.isPending} onNo={() => setDel(null)} onYes={() => del && remove.mutate(del)}
        text={`«${del?.name}» guruhi o‘chirilsinmi? Ishlarga qo‘shilgan materiallar o‘chmaydi.`} />
    </div>
  );
}
