import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Camera, Download, KeyRound, Plus, Trash2 } from 'lucide-react';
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
        <p className="m-0 text-sub">Rentgen datchigi va fotoapparat ulangan kompyuterga <b>Tish Duxtir agenti</b> o‘rnatiladi. Bemor kartasida <b>«Rasm olish»</b> bosilgach,
          shu vaqtdan olingan rentgen va fotolar o‘sha bemorning «Hujjatlar» bo‘limiga o‘zi tushadi. «Rasm olish» bosilmagan bo‘lsa — rasmlar
          <b> «Kelgan rasmlar»</b> ro‘yxatiga tushadi. Internet bo‘lmasa agent rasmlarni saqlab turadi va keyin yuboradi.</p>
        <ol className="m-0 flex list-decimal flex-col gap-1 pl-5">
          <li>Quyida agent qo‘shing — 6 xonali kod chiqadi.</li>
          <li>Kompyuterda agentni yuklab oling va ishga tushiring. Ochilgan oynada kodni kiriting.</li>
          <li>Agent oynasida papkalarni tanlang: Handy dasturi rasm saqlaydigan papka — <b>Rentgen</b>, Canon rasmlari tushadigan papka — <b>Foto</b>.</li>
        </ol>
        <a href="/agent/TishDuxtirAgent.exe" download className="mt-1 inline-flex h-9 items-center gap-2 self-start rounded-md bg-primary px-4 text-sm font-medium !text-white no-underline hover:bg-primary-hover">
          <Download size={16} /> Agentni yuklab olish (Windows 10/11)</a>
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
      <Confirm open={!!del} danger yes="O‘chirish" loading={remove.isPending} onNo={() => setDel(null)} onYes={() => del && remove.mutate(del.id)}
        text={`«${del?.name}» agenti o‘chirilsinmi? U kompyuterdan rasm yubora olmay qoladi (yuborilgan rasmlar o‘chmaydi).`} />
    </div>
  );
}
