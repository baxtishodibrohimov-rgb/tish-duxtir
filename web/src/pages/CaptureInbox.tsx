import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Images, Trash2, UserCheck } from 'lucide-react';
import { toast } from 'sonner';
import { useOrg } from '@/lib/auth';
import { http } from '@/lib/api';
import { useAction } from '@/lib/hooks';
import { dmy, hm } from '@/lib/format';
import { useTitle } from '@/lib/router';
import type { Patient } from '@/lib/types';
import { PatientPicker } from '@/components/PatientPicker';
import { Button, Card, Confirm, Empty, Modal, PageLoader, cx } from '@/components/ui';

interface Item {
  id: string; kind: 'xray' | 'image' | 'file'; name: string | null; mime: string | null; taken_at: string; received_at: string;
  label: string | null; grp: string | null; agent_id: string | null; agent: string | null; suggest_id: string | null; suggest_name: string | null; suggest_card: string | null;
}

const GAP = 10 * 60_000;   // 10 daqiqadan ortiq tanaffus — yangi guruh

/** Kelgan rasmlar: bemorga biriktirilmagan rentgen/foto (tugma bosilmagan yoki internetsiz paytda olingan). */
export function CaptureInbox() {
  useTitle('Kelgan rasmlar');
  const { branch, can } = useOrg();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['capture', 'inbox', branch.id], queryFn: () => http.get<Item[]>(`/api/capture/inbox?branch=${branch.id}`), refetchInterval: 30000 });
  // Guruhlar: rentgen dasturidagi bemor papkasi bo'yicha (Handy), qolganlari — vaqt bo'yicha (10 daqiqadan ortiq tanaffus — yangi guruh).
  const groups = useMemo(() => {
    const rows = [...(q.data ?? [])].sort((a, b) => +new Date(a.taken_at) - +new Date(b.taken_at));
    const byFolder = new Map<string, Item[]>();
    const byTime: Item[][] = [];
    for (const r of rows) {
      if (r.grp) { const k = `${r.agent_id}|${r.grp}`; byFolder.set(k, [...(byFolder.get(k) ?? []), r]); continue; }
      const last = byTime[byTime.length - 1];
      if (last && +new Date(r.taken_at) - +new Date(last[last.length - 1]!.taken_at) <= GAP) last.push(r); else byTime.push([r]);
    }
    const last = (g: Item[]) => +new Date(g[g.length - 1]!.taken_at);
    return [...byFolder.values(), ...byTime].sort((a, b) => last(b) - last(a));
  }, [q.data]);
  const done = () => { void qc.invalidateQueries({ queryKey: ['capture'] }); void qc.invalidateQueries({ queryKey: ['record_files'] }); };

  if (q.isLoading) return <PageLoader />;
  return (
    <div className="flex flex-col gap-4 p-3 sm:p-6">
      <div className="flex flex-col gap-1">
        <h1 className="m-0 flex items-center gap-2 text-2xl font-semibold"><Images size={24} className="text-primary" />Kelgan rasmlar</h1>
        <p className="m-0 text-sm text-sub">Rentgen va foto kompyuterdagi agentdan shu yerga tushadi. Rentgenlar rentgen dasturidagi bemor papkasi bo‘yicha,
          fotolar vaqt bo‘yicha guruhlangan — guruhni bir bosishda bemorga biriktiring. Taklif — o‘sha vaqtda jadvalda qabulda bo‘lgan bemor.</p>
      </div>
      {groups.length === 0 && <Card><Empty icon={<Check size={28} />}>Hamma rasmlar bemorlarga biriktirilgan</Empty></Card>}
      {groups.map((g) => <Group key={g[0]!.id} items={g} canEdit={can('patients.edit')} onDone={done} />)}
    </div>
  );
}

function Group({ items, canEdit, onDone }: { items: Item[]; canEdit: boolean; onDone: () => void }) {
  const [sel, setSel] = useState<Set<string>>(() => new Set(items.map((i) => i.id)));
  const [other, setOther] = useState<Patient | null>(null);
  const [view, setView] = useState<Item | null>(null);
  const [del, setDel] = useState(false);
  // Eng ko'p uchragan taklif
  const sug = useMemo(() => {
    const c = new Map<string, { id: string; name: string; card: string | null; n: number }>();
    for (const i of items) if (i.suggest_id) { const x = c.get(i.suggest_id) ?? { id: i.suggest_id, name: i.suggest_name ?? '', card: i.suggest_card, n: 0 }; x.n++; c.set(i.suggest_id, x); }
    return [...c.values()].sort((a, b) => b.n - a.n)[0] ?? null;
  }, [items]);
  const labels = [...new Set(items.map((i) => i.label).filter(Boolean))];
  const ids = items.filter((i) => sel.has(i.id)).map((i) => i.id);
  const assign = useAction((pid: string) => http.post<{ count: number }>('/api/capture/inbox/assign', { ids, patient_id: pid }),
    { onDone: (r) => { toast.success(`${r.count} ta rasm biriktirildi`); onDone(); } });
  const remove = useAction(() => http.post('/api/capture/inbox/delete', { ids }), { onDone: () => { setDel(false); onDone(); } });
  const first = items[0]!, last = items[items.length - 1]!;
  const nx = items.filter((i) => i.kind === 'xray').length, nf = items.length - nx;
  const toggle = (id: string) => setSel((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  return (
    <Card className="flex flex-col gap-3 p-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-semibold">{dmy(first.taken_at) !== dmy(last.taken_at) ? `${dmy(first.taken_at)} – ${dmy(last.taken_at)}`
          : `${dmy(first.taken_at)} · ${hm(first.taken_at)}${items.length > 1 && hm(last.taken_at) !== hm(first.taken_at) ? `–${hm(last.taken_at)}` : ''}`}</span>
        <span className="text-sm text-sub">{[nx && `${nx} rentgen`, nf && `${nf} foto`].filter(Boolean).join(', ')}{first.grp ? ` · papka ${first.grp}` : ''}{first.agent ? ` · ${first.agent}` : ''}</span>
        {labels.map((l) => <span key={l} className="rounded bg-warn-soft px-2 py-0.5 text-sm text-[#7c2d12]">{l!.startsWith('Handy: ') ? `Handy’da: ${l!.slice(7)}` : `Agentda yozilgan: ${l}`}</span>)}
        <span className="flex-1" />
        <button type="button" className="text-sm text-primary" onClick={() => setSel(sel.size === items.length ? new Set() : new Set(items.map((i) => i.id)))}>
          {sel.size === items.length ? 'Hammasini olib tashlash' : 'Hammasini tanlash'}</button>
      </div>
      <div className="grid grid-cols-3 gap-2 sm:grid-cols-5 lg:grid-cols-8">
        {items.map((i) => (
          <div key={i.id} className={cx('relative overflow-hidden rounded-lg border-2 bg-muted', sel.has(i.id) ? 'border-primary' : 'border-transparent opacity-60')}>
            <button type="button" onClick={() => setView(i)} className="block w-full" aria-label="Kattalashtirish">
              {i.mime?.startsWith('image/') ? <img src={`/api/capture/inbox/${i.id}/file`} alt="" loading="lazy" className="aspect-square w-full object-cover" />
                : <span className="grid aspect-square place-items-center text-xs text-sub">DICOM</span>}
            </button>
            <label className="absolute top-1 left-1 grid h-6 w-6 cursor-pointer place-items-center rounded bg-white/90 shadow">
              <input type="checkbox" checked={sel.has(i.id)} onChange={() => toggle(i.id)} aria-label="Tanlash" />
            </label>
            <span className="absolute right-1 bottom-1 rounded bg-black/60 px-1 text-[11px] text-white">{i.kind === 'xray' ? 'Rentgen' : 'Foto'} · {hm(i.taken_at)}</span>
          </div>
        ))}
      </div>
      {canEdit && (
        <div className="flex flex-wrap items-center gap-2">
          {sug && <Button variant="primary" disabled={!ids.length} loading={assign.isPending} onClick={() => assign.mutate(sug.id)}>
            <UserCheck size={16} /> {sug.name || 'Ismsiz'}{sug.card ? ` (№${sug.card})` : ''} ga biriktirish</Button>}
          <div className="flex min-w-[280px] flex-1 items-center gap-2">
            <div className="flex-1"><PatientPicker value={other} onChange={setOther} /></div>
            {other && <Button variant={sug ? 'outline' : 'primary'} disabled={!ids.length} loading={assign.isPending} onClick={() => assign.mutate(other.id)}>Biriktirish</Button>}
          </div>
          <Button variant="danger" disabled={!ids.length} onClick={() => setDel(true)}><Trash2 size={15} /> O‘chirish</Button>
        </div>
      )}
      <Confirm open={del} danger text={`Tanlangan ${ids.length} ta rasm o‘chirilsinmi? Qaytarib bo‘lmaydi.`} yes="O‘chirish" loading={remove.isPending}
        onYes={() => remove.mutate(undefined)} onNo={() => setDel(false)} />
      {view && (
        <Modal open onClose={() => setView(null)} title={`${view.kind === 'xray' ? 'Rentgen' : 'Foto'} · ${dmy(view.taken_at)} ${hm(view.taken_at)}`} width={1000}>
          <img src={`/api/capture/inbox/${view.id}/file`} alt="" className="max-h-[75vh] w-full object-contain" />
        </Modal>
      )}
    </Card>
  );
}
