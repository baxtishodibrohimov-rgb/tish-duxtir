import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Camera, Check, ChevronRight, Images, Trash2, UserCheck, UserPlus } from 'lucide-react';
import { toast } from 'sonner';
import { useOrg } from '@/lib/auth';
import { http } from '@/lib/api';
import { useAction } from '@/lib/hooks';
import { dmy, hm, isoDate } from '@/lib/format';
import { useQueryParam, useTitle } from '@/lib/router';
import { PatientPicker } from '@/components/PatientPicker';
import { SCAN_KIND, ScanList } from '@/components/ScanList';
import { useCapture } from '@/lib/capture';
import { ToothIcon } from '@/pages/Settings';
import { Button, Card, Confirm, Empty, Modal, PageLoader, cx } from '@/components/ui';

interface Item {
  id: string; kind: 'xray' | 'image' | 'file'; name: string | null; mime: string | null; taken_at: string; received_at: string;
  label: string | null; grp: string | null; agent_id: string | null; agent: string | null;
  suggest_id: string | null; suggest_name: string | null; suggest_card: string | null;          // jadval bo'yicha
  name_id?: string; name_name?: string; name_card?: string; name_many?: boolean;               // rentgen dasturidagi ism bo'yicha
}
interface Sug { id: string; name: string; card: string | null; why: string }

const isHandy = (i: Item) => i.kind !== 'image';
const handyName = (i: Item) => (i.label?.startsWith('Handy: ') ? i.label.slice(7) : null);
const t = (i: Item) => +new Date(i.taken_at);

/** Takliflar: avval rentgen dasturidagi ismga mos bemor, keyin o'sha vaqtda jadvalda bo'lgan bemor (eng ko'p uchragani). */
function suggestions(items: Item[]): Sug[] {
  const out: Sug[] = [];
  const byName = items.find((i) => i.name_id);
  if (byName) out.push({ id: byName.name_id!, name: byName.name_name!, card: byName.name_card ?? null, why: byName.name_many ? 'ism bo‘yicha (bir nechta mos)' : 'ism bo‘yicha' });
  const c = new Map<string, Sug & { n: number }>();
  for (const i of items) if (i.suggest_id) { const x = c.get(i.suggest_id) ?? { id: i.suggest_id, name: i.suggest_name ?? '', card: i.suggest_card, why: 'jadval bo‘yicha', n: 0 }; x.n++; c.set(i.suggest_id, x); }
  const sch = [...c.values()].sort((a, b) => b.n - a.n)[0];
  if (sch && !out.some((s) => s.id === sch.id)) out.push(sch);
  return out;
}

/** Bulutcha: agentdan kelgan, hali bemorga biriktirilmagan rentgen (Handy) va foto (kamera). */
export function CaptureInbox() {
  useTitle('Kelgan rasmlar');
  const { branch, can } = useOrg();
  const qc = useQueryClient();
  const [view, setView] = useQueryParam<'' | 'handy' | 'camera' | 'scan' | 'cbct'>('v', '');
  const cap = useCapture().data;
  const q = useQuery({ queryKey: ['capture', 'inbox', branch.id], queryFn: () => http.get<Item[]>(`/api/capture/inbox?branch=${branch.id}`), refetchInterval: 30000 });
  const done = () => { void qc.invalidateQueries({ queryKey: ['capture'] }); void qc.invalidateQueries({ queryKey: ['record_files'] }); };
  const all = q.data ?? [];
  const handy = all.filter(isHandy);
  const camera = all.filter((i) => !isHandy(i));
  // Handy: bemor papkasi bo'yicha (papka bo'lmasa — ism bo'yicha)
  const handyGroups = useMemo(() => {
    const m = new Map<string, Item[]>();
    for (const i of [...handy].sort((a, b) => t(a) - t(b))) {
      const k = `${i.agent_id}|${i.grp ?? handyName(i) ?? i.id}`;
      m.set(k, [...(m.get(k) ?? []), i]);
    }
    return [...m.values()].sort((a, b) => t(b[b.length - 1]!) - t(a[a.length - 1]!));
  }, [q.data]); // eslint-disable-line react-hooks/exhaustive-deps

  if (q.isLoading) return <PageLoader />;
  const editable = can('patients.edit');
  return (
    <div className="flex flex-col gap-4 p-3 sm:p-6">
      <div className="flex flex-wrap items-center gap-3">
        {view && <button type="button" onClick={() => setView('')} className="inline-flex h-9 items-center gap-1.5 rounded-md border border-line bg-white px-3 text-sm hover:bg-muted"><ArrowLeft size={16} /> Orqaga</button>}
        <h1 className="m-0 flex items-center gap-2 text-2xl font-semibold">
          {view === 'handy' ? <><ToothIcon size={24} /> Rentgen — Handy</> : view === 'camera' ? <><Camera size={24} className="text-primary" /> Kamera — fotolar</>
            : view === 'scan' || view === 'cbct' ? <>{(() => { const I = SCAN_KIND[view].icon; return <I size={24} className="text-primary" />; })()} {SCAN_KIND[view].title} — biriktirilmaganlar</>
            : <><Images size={24} className="text-primary" /> Kelgan rasmlar</>}
        </h1>
      </div>

      {!view && (
        <>
          <p className="m-0 text-sm text-sub">Hali bemorga biriktirilmagan rasmlar, skanlar va 3D rentgenlar. Bo‘limni tanlang.</p>
          <div className="grid gap-4 sm:grid-cols-2 lg:max-w-[900px]">
            <SourceCard icon={<ToothIcon size={30} />} title="Rentgen" sub="Handy" onClick={() => setView('handy')}
              line={handy.length ? `${handyGroups.length} ta bemor · ${handy.length} ta rentgen` : 'Bo‘sh'} last={handy[0]?.taken_at} />
            <SourceCard icon={<Camera size={30} className="text-primary" />} title="Kamera" sub="foto" onClick={() => setView('camera')}
              line={camera.length ? `${camera.length} ta rasm` : 'Bo‘sh'} last={camera[0]?.taken_at} />
            <SourceCard icon={<SCAN_KIND.scan.icon size={30} className="text-primary" />} title="Skaner" sub="ZIP" onClick={() => setView('scan')}
              line={cap?.scans?.scan ? `${cap.scans.scan} ta skan` : 'Bo‘sh'} />
            <SourceCard icon={<SCAN_KIND.cbct.icon size={30} className="text-primary" />} title="3D rentgen" sub="Telegram guruhidan" onClick={() => setView('cbct')}
              line={cap?.scans?.cbct ? `${cap.scans.cbct} ta fayl` : 'Bo‘sh'} />
          </div>
        </>
      )}

      {view === 'handy' && (handyGroups.length === 0
        ? <Card><Empty icon={<Check size={28} />}>Hamma rentgenlar bemorlarga biriktirilgan</Empty></Card>
        : <div className="grid items-start gap-4 md:grid-cols-2 xl:grid-cols-3">
            {handyGroups.map((g) => <HandyCard key={g[0]!.id} items={g} canEdit={editable} onDone={done} />)}
          </div>)}

      {(view === 'scan' || view === 'cbct') && <ScanList kind={view} fresh />}

      {view === 'camera' && (camera.length === 0
        ? <Card><Empty icon={<Check size={28} />}>Hamma fotolar bemorlarga biriktirilgan</Empty></Card>
        : <CameraGrid items={camera} canEdit={editable} onDone={done} />)}
    </div>
  );
}

function SourceCard({ icon, title, sub, line, last, onClick }: { icon: React.ReactNode; title: string; sub: string; line: string; last?: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="flex items-center gap-4 rounded-xl border border-line bg-white p-5 text-left shadow-[0_1px_2px_rgba(7,18,30,.05)] hover:border-primary hover:shadow-pop">
      <span className="grid h-14 w-14 flex-none place-items-center rounded-xl bg-primary-soft">{icon}</span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-lg font-semibold">{title} <span className="text-sm font-normal text-sub">({sub})</span></span>
        <span className="text-[15px]">{line}</span>
        {last && <span className="text-xs text-sub">oxirgisi: {dmy(last)} {hm(last)}</span>}
      </span>
      <ChevronRight size={20} className="text-faint" />
    </button>
  );
}

/** Rasm doim tiniq; tanlangani — ko'k ramka va belgi. Ro'yxatda faqat kichik nusxa (?thumb=1) yuklanadi. */
function Thumb({ i, selected, onToggle, onOpen, big }: { i: Item; selected: boolean; onToggle: () => void; onOpen: () => void; big?: boolean }) {
  return (
    <div className={cx('relative overflow-hidden rounded-lg border-[3px] bg-muted transition-colors', selected ? 'border-primary' : 'border-transparent', big && 'w-full')}>
      <button type="button" onClick={onOpen} className="block w-full" aria-label="Kattalashtirish">
        {i.mime?.startsWith('image/') ? <img src={`/api/capture/inbox/${i.id}/file?thumb=1`} alt="" loading="lazy" decoding="async" className="aspect-square w-full object-cover" />
          : <span className="grid aspect-square place-items-center text-xs text-sub">DICOM</span>}
      </button>
      <button type="button" onClick={onToggle} role="checkbox" aria-checked={selected} aria-label="Tanlash"
        className={cx('absolute top-1 left-1 grid h-6 w-6 place-items-center rounded-md border-2 shadow', selected ? 'border-primary bg-primary text-white' : 'border-white bg-black/25 text-transparent hover:bg-black/40')}>
        <Check size={15} strokeWidth={3} />
      </button>
      <span className="absolute right-1 bottom-1 rounded bg-black/60 px-1 text-[11px] text-white">{hm(i.taken_at)}</span>
    </div>
  );
}

function Viewer({ i, onClose }: { i: Item; onClose: () => void }) {
  return (
    <Modal open onClose={onClose} title={`${isHandy(i) ? 'Rentgen' : 'Foto'} · ${dmy(i.taken_at)} ${hm(i.taken_at)}${handyName(i) ? ` · ${handyName(i)}` : ''}`} width={1000}>
      <div className="relative grid place-items-center">
        <img src={`/api/capture/inbox/${i.id}/file?thumb=1`} alt="" aria-hidden className="absolute max-h-[75vh] w-full object-contain blur-[1px]" />
        <img src={`/api/capture/inbox/${i.id}/file`} alt="" className="relative max-h-[75vh] w-full object-contain" />
      </div>
    </Modal>
  );
}

/** Biriktirish: «Bemorga biriktirish» → bemor qidirish → tasdiqlash → davolash tarixiga yoziladi. Takliflar — tezkor tanlov. */
function AssignBar({ ids, sugs, onDone, compact }: { ids: string[]; sugs: Sug[]; onDone: () => void; compact?: boolean }) {
  const [picking, setPicking] = useState(false);
  const [target, setTarget] = useState<{ id: string; name: string } | null>(null);
  const [del, setDel] = useState(false);
  const assign = useAction((pid: string) => http.post<{ count: number }>('/api/capture/inbox/assign', { ids, patient_id: pid }),
    { onDone: (r) => { toast.success(`${r.count} ta rasm «${target?.name ?? ''}» davolash tarixiga yozildi`); setTarget(null); onDone(); } });
  const remove = useAction(() => http.post('/api/capture/inbox/delete', { ids }), { onDone: () => { setDel(false); onDone(); } });
  return (
    <div className={cx('flex flex-wrap items-center gap-2', compact && 'flex-col items-stretch')}>
      {sugs.map((s, k) => (
        <Button key={s.id} variant={k === 0 ? 'soft' : 'outline'} disabled={!ids.length}
          onClick={() => setTarget({ id: s.id, name: s.name || 'Ismsiz' })} title={`Taklif ${s.why}`} className="!justify-start">
          <UserCheck size={16} /> <span className="truncate">{s.name || 'Ismsiz'}{s.card ? ` №${s.card}` : ''}</span>
          <span className="text-[11px] font-normal opacity-75">{s.why}</span>
        </Button>
      ))}
      <Button variant="primary" disabled={!ids.length} onClick={() => setPicking(true)} className={compact ? '' : 'min-w-[200px]'}>
        <UserPlus size={16} /> Bemorga biriktirish{ids.length ? ` (${ids.length})` : ''}
      </Button>
      {!compact && <span className="flex-1" />}
      <Button variant="danger" disabled={!ids.length} onClick={() => setDel(true)} className={compact ? 'self-end' : ''}><Trash2 size={15} /> O‘chirish</Button>

      {picking && (
        <Modal open onClose={() => setPicking(false)} title={`${ids.length} ta rasm — qaysi bemorga?`} width={520}>
          <div className="min-h-[320px]">
            <PatientPicker value={null} autoFocus onChange={(p) => { if (p) { setPicking(false); setTarget({ id: p.id, name: p.full_name }); } }} />
          </div>
        </Modal>
      )}
      <Confirm open={!!target} yes="Ha, yozilsin" loading={assign.isPending} onNo={() => setTarget(null)} onYes={() => target && assign.mutate(target.id)}
        text={<><b>{ids.length} ta rasm</b> <b>{target?.name}</b> davolash tarixiga yozilsinmi?</>} />
      <Confirm open={del} danger text={`Tanlangan ${ids.length} ta rasm o‘chirilsinmi? Qaytarib bo‘lmaydi.`} yes="O‘chirish" loading={remove.isPending}
        onYes={() => remove.mutate(undefined)} onNo={() => setDel(false)} />
    </div>
  );
}

/** Handy: bitta bemor (Handy papkasi) — bitta kartochka. */
function HandyCard({ items, canEdit, onDone }: { items: Item[]; canEdit: boolean; onDone: () => void }) {
  const [sel, setSel] = useState<Set<string>>(() => new Set(items.map((i) => i.id)));
  const [view, setView] = useState<Item | null>(null);
  const first = items[0]!, last = items[items.length - 1]!;
  const name = items.map(handyName).find(Boolean);
  const ids = items.filter((i) => sel.has(i.id)).map((i) => i.id);
  const toggle = (id: string) => setSel((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  return (
    <Card className="flex flex-col gap-3 p-4">
      <div className="flex flex-col">
        <span className="text-[17px] font-semibold">{name || (first.grp ? `Handy papkasi ${first.grp}` : 'Ismsiz')}</span>
        <span className="text-sm text-sub">{items.length} ta rentgen · {dmy(first.taken_at) === dmy(last.taken_at) ? `${dmy(last.taken_at)} ${hm(last.taken_at)}` : `${dmy(first.taken_at)} – ${dmy(last.taken_at)}`}
          {first.agent ? ` · ${first.agent}` : ''}</span>
      </div>
      <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
        {items.map((i) => <Thumb key={i.id} i={i} selected={sel.has(i.id)} onToggle={() => toggle(i.id)} onOpen={() => setView(i)} />)}
      </div>
      {canEdit && <AssignBar ids={ids} sugs={suggestions(items)} onDone={onDone} compact />}
      {view && <Viewer i={view} onClose={() => setView(null)} />}
    </Card>
  );
}

/** Kamera: fotolar kunlar bo'yicha; belgilab, pastdagi paneldan biriktiriladi. */
function CameraGrid({ items, canEdit, onDone }: { items: Item[]; canEdit: boolean; onDone: () => void }) {
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [view, setView] = useState<Item | null>(null);
  const days = useMemo(() => {
    const m = new Map<string, Item[]>();
    for (const i of [...items].sort((a, b) => t(b) - t(a))) { const d = isoDate(new Date(i.taken_at)); m.set(d, [...(m.get(d) ?? []), i]); }
    return [...m.entries()];
  }, [items]);
  const today = isoDate(new Date()), yest = isoDate(new Date(Date.now() - 86400000));
  const dayLabel = (d: string) => (d === today ? 'Bugun' : d === yest ? 'Kecha' : dmy(d));
  const toggle = (id: string) => setSel((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const setMany = (list: Item[], on: boolean) => setSel((s) => { const n = new Set(s); for (const i of list) { if (on) n.add(i.id); else n.delete(i.id); } return n; });
  const chosen = items.filter((i) => sel.has(i.id));
  return (
    <div className="flex flex-col gap-4 pb-28">
      {days.map(([d, list]) => {
        const allOn = list.every((i) => sel.has(i.id));
        return (
          <Card key={d} className="flex flex-col gap-3 p-4">
            <div className="flex items-center gap-3">
              <span className="font-semibold">{dayLabel(d)}</span><span className="text-sm text-sub">{list.length} ta foto</span>
              <span className="flex-1" />
              <button type="button" className="text-sm text-primary" onClick={() => setMany(list, !allOn)}>{allOn ? 'Belgini olib tashlash' : 'Hammasini belgilash'}</button>
            </div>
            <div className="grid grid-cols-3 gap-2 sm:grid-cols-5 lg:grid-cols-8">
              {list.map((i) => <Thumb key={i.id} i={i} selected={sel.has(i.id)} onToggle={() => toggle(i.id)} onOpen={() => setView(i)} />)}
            </div>
          </Card>
        );
      })}
      {canEdit && chosen.length > 0 && (
        <div className="fixed inset-x-0 bottom-[calc(60px+env(safe-area-inset-bottom))] z-30 border-t border-line bg-white px-3 py-3 shadow-[0_-4px_16px_rgba(7,18,30,.08)] md:bottom-0 sm:px-6">
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-sm font-medium">{chosen.length} ta foto tanlandi</span>
            <button type="button" className="text-sm text-sub hover:text-fg" onClick={() => setSel(new Set())}>bekor qilish</button>
            <div className="min-w-0 flex-1"><AssignBar ids={chosen.map((i) => i.id)} sugs={suggestions(chosen)} onDone={() => { setSel(new Set()); onDone(); }} /></div>
          </div>
        </div>
      )}
      {view && <Viewer i={view} onClose={() => setView(null)} />}
    </div>
  );
}
