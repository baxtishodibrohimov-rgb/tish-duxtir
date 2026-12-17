import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Archive, Camera, FolderArchive, KeyRound, Plus, RotateCcw, Send, Trash2 } from 'lucide-react';
import { useOrg } from '@/lib/auth';
import { http } from '@/lib/api';
import { useAction } from '@/lib/hooks';
import { dmyhm } from '@/lib/format';
import { Button, Card, Confirm, Input, Select, cx } from '@/components/ui';

interface Agent {
  id: string; name: string; branch_id: string; branch: string; version: string | null; last_seen_at: string | null; created_at: string;
  paired: boolean; pair_code: string | null; pair_expires: string | null; files: number;
}

/** Sozlamalar → Rasm agenti: rentgen (Handy) va foto (Canon) rasmlarini kompyuterdan avtomatik yuboradigan dastur. */
export function AgentSettings() {
  const { branches, branch } = useOrg();
  const q = useQuery({ queryKey: ['capture', 'agents'], queryFn: () => http.get<Agent[]>('/api/capture/agents'), refetchInterval: 15000 });
  const [name, setName] = useState('');
  const [br, setBr] = useState(branch.id);
  const [del, setDel] = useState<Agent | null>(null);
  const add = useAction(() => http.post('/api/capture/agents', { name: name.trim(), branch_id: br }), { onDone: () => { setName(''); void q.refetch(); } });
  const code = useAction((id: string) => http.post(`/api/capture/agents/${id}/code`), { onDone: () => void q.refetch() });
  const remove = useAction((id: string) => http.del(`/api/capture/agents/${id}`), { onDone: () => { setDel(null); void q.refetch(); } });
  const online = (a: Agent) => !!a.last_seen_at && Date.now() - +new Date(a.last_seen_at) < 2 * 60_000;

  return (
    <div className="flex max-w-[900px] flex-col gap-4">
      <Card className="flex flex-col gap-2 p-5 text-sm">
        <h2 className="m-0 flex items-center gap-2 text-base font-semibold"><Camera size={18} className="text-primary" />Rentgen va foto avtomatik bemor kartasiga</h2>
        <p className="m-0 text-sub">Rentgen datchigi va fotoapparat ulangan kompyuterga <b>Tish Duxtir agenti</b> o‘rnatiladi. Agent rentgen va foto papkalarini
          kuzatadi va yangi rasmlarni Tish Duxtir'ga yuboradi. Hamma rasm tepadagi <b>bulutcha</b>ga («Kelgan rasmlar») tushadi,
          u yerdan shifokor bemorga biriktiradi va rasm bemorning <b>davolash tarixi</b>ga «Rentgen» / «Foto» yozuvi bo‘lib tushadi.</p>
        <ol className="m-0 flex list-decimal flex-col gap-1 pl-5">
          <li>Quyida agent qo‘shing — 6 xonali kod chiqadi (1 kun amal qiladi).</li>
          <li>Rentgen/kamera kompyuteridagi agent dasturida shu kodni kiriting. Agent alohida o‘rnatiladi.</li>
          <li>Kelgan rasmlar tepadagi <b>bulutcha</b>da ko‘rinadi — u yerdan bemorlarga biriktiriladi.</li>
        </ol>
      </Card>

      <Card className="overflow-x-auto">
        <div className="border-b border-line bg-muted px-4 py-2 text-sm font-semibold">Agentlar (kompyuterlar)</div>
        {(q.data ?? []).length === 0 && <div className="p-6 text-center text-sm text-sub">Hali agent qo‘shilmagan</div>}
        {(q.data ?? []).map((a) => (
          <div key={a.id} className="flex flex-wrap items-center gap-3 border-t border-line px-4 py-3 text-sm first:border-t-0">
            <span className={cx('h-2.5 w-2.5 flex-none rounded-full', online(a) ? 'bg-ok' : a.paired ? 'bg-faint' : 'bg-warn')} />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="font-medium">{a.name} <span className="font-normal text-sub">· {a.branch}</span></span>
              <span className="text-xs text-sub">
                {!a.paired ? 'Hali ulanmagan' : online(a) ? 'Aloqada' : a.last_seen_at ? `Oxirgi aloqa: ${dmyhm(a.last_seen_at)}` : '—'}
                {a.version && ` · v${a.version}`}{a.files > 0 && ` · ${a.files} ta rasm yuborgan`}
              </span>
            </span>
            {a.pair_code && <span className="flex flex-col items-end">
              <span className="font-mono text-xl font-bold tracking-[0.2em] text-primary">{a.pair_code}</span>
              <span className="text-[11px] text-sub">ulash kodi · {dmyhm(a.pair_expires!)} gacha</span>
            </span>}
            {!a.pair_code && <Button size="sm" onClick={() => code.mutate(a.id)} loading={code.isPending && code.variables === a.id} title="Agentni qayta o‘rnatganda kerak"><KeyRound size={14} /> {a.paired ? 'Qayta ulash kodi' : 'Yangi kod'}</Button>}
            <Button size="sm" variant="danger" onClick={() => setDel(a)} aria-label="O‘chirish"><Trash2 size={14} /></Button>
          </div>
        ))}
        <form className="flex flex-wrap items-center gap-2 border-t border-line bg-surface px-4 py-3" onSubmit={(e) => { e.preventDefault(); if (name.trim()) add.mutate(undefined); }}>
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Nomi, masalan: Rentgen noutbuki" aria-label="Agent nomi" className="!w-64" />
          {branches.length > 1 && <Select value={br} onChange={(e) => setBr(e.target.value)} aria-label="Filial" className="!w-48">
            {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select>}
          <Button type="submit" variant="primary" disabled={!name.trim()} loading={add.isPending}><Plus size={15} /> Agent qo‘shish</Button>
        </form>
      </Card>
      <ScanSettings />
      <VaultSettings />
      <Confirm open={!!del} danger yes="O‘chirish" loading={remove.isPending} onNo={() => setDel(null)} onYes={() => del && remove.mutate(del.id)}
        text={`«${del?.name}» agenti o‘chirilsinmi? U kompyuterdan rasm yubora olmay qoladi (yuborilgan rasmlar o‘chmaydi).`} />
    </div>
  );
}

interface ScanCfg {
  bot: boolean; max_mb: number; linked: boolean; code: string | null; staff: string[]; cbct_linked: boolean; cbct_code: string | null;
  people: { id: string; name: string; type: string; telegram_name: string | null }[];
  recent: { name: string; size_bytes: number; sent_to: number; error: string | null; created_at: string; pending: boolean; old: boolean; agent: string | null }[];
}
const TYPE: Record<string, string> = { doctor: 'shifokor', assistant: 'hamshira', technician: 'texnik', lab: 'laboratoriya', supplier: 'yetkazuvchi', other: '' };

/** Skaner (ZIP) fayllari: agent yuboradi, bot Telegram kanalga va tanlangan xodimlarga jo'natadi. */
function ScanSettings() {
  const q = useQuery({ queryKey: ['capture', 'scan'], queryFn: () => http.get<ScanCfg>('/api/capture/scan-settings'), refetchInterval: (x) => (x.state.data?.recent.some((r) => r.pending) ? 10000 : false) });
  const link = useAction(() => http.post('/api/capture/scan-link'), { onDone: () => void q.refetch() });
  const unlink = useAction(() => http.del('/api/capture/scan-link'), { success: 'Kanal uzildi', onDone: () => void q.refetch() });
  const save = useAction((staff: string[]) => http.patch('/api/capture/scan-settings', { staff }), { onDone: () => void q.refetch() });
  const glink = useAction(() => http.post('/api/capture/cbct-link'), { onDone: () => void q.refetch() });
  const gunlink = useAction(() => http.del('/api/capture/cbct-link'), { success: 'Guruh uzildi', onDone: () => void q.refetch() });
  const s = q.data;
  if (!s) return null;
  const toggle = (id: string) => save.mutate(s.staff.includes(id) ? s.staff.filter((x) => x !== id) : [...s.staff, id]);
  return (
    <Card className="flex flex-col gap-3 p-5 text-sm">
      <h2 className="m-0 flex items-center gap-2 text-base font-semibold"><FolderArchive size={18} className="text-primary" />Skaner fayllari kimga boradi</h2>
      <p className="m-0 text-sub">Agent skanerdan chiqqan ZIP faylni ({s.max_mb >= 1000 ? `${(s.max_mb / 1000).toFixed(0)} GB` : `${s.max_mb} MB`} gacha) Tish Duxtir'ga yuboradi, bot uni Telegram kanalga va quyida belgilangan xodimlarga jo‘natadi.</p>
      {!s.bot && <div className="rounded-lg bg-warn/10 px-3 py-2 text-warn">Serverda Telegram bot sozlanmagan.</div>}

      <div className="flex flex-col gap-1.5">
        <b>1. Telegram kanal</b>
        {s.linked ? (
          <span className="flex flex-wrap items-center gap-2"><span className="text-ok">✓ Kanal ulangan</span>
            <Button size="sm" variant="ghost" onClick={() => unlink.mutate(undefined)} loading={unlink.isPending}>Uzish</Button></span>
        ) : s.code ? (
          <span className="flex flex-col gap-1 text-sub">
            <span>Botni kanalga <b>administrator</b> qilib qo‘shing, keyin kanalga shu xabarni yozing:</span>
            <code className="w-fit rounded bg-muted px-2 py-1 text-[13px] text-fg">/skaner {s.code}</code>
            <Button size="sm" className="w-fit" onClick={() => void q.refetch()}>Tekshirish</Button>
          </span>
        ) : <Button size="sm" className="w-fit" disabled={!s.bot} onClick={() => link.mutate(undefined)} loading={link.isPending}><Send size={14} /> Kanalni ulash</Button>}
      </div>

      <div className="flex flex-col gap-1.5">
        <b>3D rentgen guruhi</b>
        <span className="text-sub">Rentgenchilar 3D rentgen tashlaydigan Telegram guruh. Faqat RAR, ZIP va 7z fayllar olinadi (rasm va ekran rasmlari o‘tkazib yuboriladi). Har bir fayl kanalga ko‘chiriladi va bulutchada «3D rentgen» bo‘limiga tushadi — u yerda bemorga biriktirasiz.
          Guruhdagi eski fayllarni botga <b>forward</b> qiling (guruh a’zosi bo‘lsangiz qabul qilinadi).</span>
        {s.cbct_linked ? (
          <span className="flex flex-wrap items-center gap-2"><span className="text-ok">✓ Guruh ulangan</span>
            <Button size="sm" variant="ghost" onClick={() => gunlink.mutate(undefined)} loading={gunlink.isPending}>Uzish</Button></span>
        ) : s.cbct_code ? (
          <span className="flex flex-col gap-1 text-sub">
            <span>Botni guruhga <b>administrator</b> qilib qo‘shing, keyin guruhga shu xabarni yozing:</span>
            <code className="w-fit rounded bg-muted px-2 py-1 text-[13px] text-fg">/rentgen {s.cbct_code}</code>
            <Button size="sm" className="w-fit" onClick={() => void q.refetch()}>Tekshirish</Button>
          </span>
        ) : <Button size="sm" className="w-fit" disabled={!s.bot} onClick={() => glink.mutate(undefined)} loading={glink.isPending}><Send size={14} /> Guruhni ulash</Button>}
      </div>

      <div className="flex flex-col gap-1.5">
        <b>2. Xodimlar (Telegrami ulanganlar)</b>
        {s.people.length === 0 && <span className="text-sub">Telegrami ulangan xodim yo‘q. Kassa → kontragent kartasida «Telegramni ulash» orqali ulanadi.</span>}
        <div className="flex flex-wrap gap-2">
          {s.people.map((p) => {
            const on = s.staff.includes(p.id);
            return (
              <button key={p.id} type="button" onClick={() => toggle(p.id)} disabled={save.isPending || (!on && s.staff.length >= 5)} aria-pressed={on}
                className={cx('flex items-center gap-2 rounded-lg border px-3 py-1.5 text-left disabled:opacity-60', on ? 'border-primary bg-primary/10 text-primary' : 'border-line bg-white')}>
                <span className={cx('grid h-4 w-4 place-items-center rounded border text-[11px]', on ? 'border-primary bg-primary text-white' : 'border-line')}>{on && '✓'}</span>
                <span>{p.name}{TYPE[p.type] && <span className="text-sub"> · {TYPE[p.type]}</span>}</span>
              </button>
            );
          })}
        </div>
      </div>

      {s.recent.length > 0 && (
        <div className="flex flex-col gap-1">
          <b>Oxirgi skaner fayllari</b>
          {s.recent.map((r, i) => (
            <span key={i} className="text-xs text-sub">{dmyhm(r.created_at)} · {r.name}{r.old ? ' (eski, faqat kanalga)' : ''} · {(r.size_bytes / 1048576).toFixed(1)} MB · {r.agent ?? '—'} ·{' '}
              {r.sent_to > 0 ? <span className="text-ok">{r.sent_to} ta manzilga ketdi</span>
                : r.pending ? <span className="text-warn">navbatda{r.error ? ` (qayta urinadi: ${r.error})` : '…'}</span>
                : <span className="text-bad">ketmadi{r.error ? `: ${r.error}` : ''}</span>}</span>
          ))}
        </div>
      )}
    </Card>
  );
}

interface VaultItem { id: string; kind: 'video' | 'file' | 'note'; name: string | null; collection: string | null; section: string | null; caption: string | null;
  size_bytes: number; received: number; status: 'uploading' | 'queued' | 'posted' | 'failed'; error: string | null; attempts: number; created_at: string; posted_at: string | null }
interface VaultCfg { linked: boolean; code: string | null; counts: { uploading: number; queued: number; posted: number; failed: number };
  used_bytes: number; limit_bytes: number; max_file_bytes: number; items: VaultItem[] }
const GB = (n: number) => `${(n / 1024 ** 3).toFixed(n >= 10 * 1024 ** 3 ? 0 : 1)} GB`;
const MBs = (n: number) => (n >= 1024 ** 3 ? GB(n) : `${(n / 1048576).toFixed(n >= 1048576 * 10 ? 0 : 1)} MB`);
const VST: Record<VaultItem['status'], [string, string]> = {
  uploading: ['yuklanmoqda', 'text-primary'], queued: ['navbatda', 'text-warn'], posted: ['kanalda', 'text-ok'], failed: ['xato', 'text-bad'],
};

/** Katta fayllar arxivi: agent bo'laklab yuklagan kurs videolari va bemor papkalari (ZIP) — bot orqali alohida kanalga, tartib bilan. */
function VaultSettings() {
  const q = useQuery({ queryKey: ['vault'], queryFn: () => http.get<VaultCfg>('/api/vault'),
    refetchInterval: (x) => (x.state.data && (x.state.data.counts.uploading || x.state.data.counts.queued) ? 10000 : 60000) });
  const code = useAction(() => http.post('/api/vault/code'), { onDone: () => void q.refetch() });
  const unlink = useAction(() => http.del('/api/vault/link'), { success: 'Kanal uzildi', onDone: () => void q.refetch() });
  const retry = useAction((id: string) => http.post(`/api/vault/${id}/retry`), { success: 'Navbatga qaytarildi', onDone: () => void q.refetch() });
  const drop = useAction((id: string) => http.del(`/api/vault/${id}`), { success: 'Navbatdan olib tashlandi', onDone: () => void q.refetch() });
  const s = q.data;
  if (!s) return null;
  const c = s.counts;
  return (
    <Card className="flex flex-col gap-3 p-5 text-sm">
      <h2 className="m-0 flex items-center gap-2 text-base font-semibold"><Archive size={18} className="text-primary" />Katta fayllar arxivi</h2>
      <span className="text-sub">Agentning «Arxiv» bo‘limidan yuborilgan kurs videolari va bemor papkalari (ZIP) shu kanalga <b>yuborilgan tartibda</b> joylanadi.
        Bitta fayl {MBs(s.max_file_bytes)} gacha — kattaroq videoni agent o‘zi bo‘laklarga bo‘ladi. Kanalga joylangach fayl serverdan o‘chiriladi.</span>
      {s.linked ? (
        <span className="flex flex-wrap items-center gap-2"><span className="text-ok">✓ Arxiv kanali ulangan</span>
          <Button size="sm" variant="ghost" onClick={() => unlink.mutate(undefined)} loading={unlink.isPending}>Uzish</Button></span>
      ) : s.code ? (
        <span className="flex flex-col gap-1 text-sub">
          <span>Yopiq kanal oching, botni kanalga <b>administrator</b> qiling, keyin kanalga shu xabarni yozing:</span>
          <code className="w-fit rounded bg-muted px-2 py-1 text-[13px] text-fg">/fayllar {s.code}</code>
          <Button size="sm" className="w-fit" onClick={() => void q.refetch()}>Tekshirish</Button>
        </span>
      ) : <Button size="sm" className="w-fit" onClick={() => code.mutate(undefined)} loading={code.isPending}><Send size={14} /> Arxiv kanalini ulash</Button>}

      <div className="flex flex-wrap gap-x-5 gap-y-1">
        <span>Kanalda: <b>{c.posted}</b></span><span>Navbatda: <b>{c.queued}</b></span><span>Yuklanmoqda: <b>{c.uploading}</b></span>
        {c.failed > 0 && <span className="text-bad">Xato: <b>{c.failed}</b></span>}
        <span className="text-sub">Serverda vaqtincha: {GB(s.used_bytes)} / {GB(s.limit_bytes)}</span>
      </div>

      {s.items.length > 0 && (
        <div className="flex max-h-[420px] flex-col overflow-y-auto rounded-lg border border-line">
          {s.items.map((it) => {
            const [label, tone] = VST[it.status];
            const title = it.kind === 'note' ? (it.caption ?? '').split('\n')[0] : it.name;
            return (
              <div key={it.id} className="flex items-center gap-3 border-t border-line px-3 py-2 first:border-t-0">
                <span className="w-5 flex-none text-center">{it.kind === 'video' ? '🎬' : it.kind === 'file' ? '🗂' : '📚'}</span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate font-medium">{title || '—'}</span>
                  <span className="truncate text-xs text-sub">{[it.collection, it.section].filter(Boolean).join(' · ')}{it.kind !== 'note' && ` · ${MBs(it.size_bytes)}`} · {dmyhm(it.posted_at ?? it.created_at)}</span>
                  {it.status === 'uploading' && it.size_bytes > 0 && (
                    <span className="mt-1 h-1.5 w-full max-w-[280px] overflow-hidden rounded-full bg-muted"><span className="block h-full bg-primary" style={{ width: `${Math.round((it.received * 100) / it.size_bytes)}%` }} /></span>)}
                  {it.error && it.status !== 'posted' && <span className="truncate text-xs text-bad" title={it.error}>{it.error}</span>}
                </span>
                <span className={cx('flex-none text-xs font-medium', tone)}>{label}{it.status === 'uploading' && it.size_bytes > 0 ? ` ${Math.round((it.received * 100) / it.size_bytes)}%` : ''}</span>
                {it.status === 'failed' && <Button size="sm" variant="ghost" aria-label="Qayta urinish" title="Qayta urinish" onClick={() => retry.mutate(it.id)}><RotateCcw size={14} /></Button>}
                {it.status !== 'posted' && <Button size="sm" variant="ghost" aria-label="Navbatdan olib tashlash" title="Navbatdan olib tashlash"
                  onClick={() => { if (confirm('Navbatdan olib tashlansinmi? Serverdagi vaqtinchalik fayl o‘chiriladi.')) drop.mutate(it.id); }}><Trash2 size={14} /></Button>}
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
}
