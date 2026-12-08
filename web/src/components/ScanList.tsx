// Skaner (og'iz skaneri, ZIP) va 3D rentgen (Telegram guruhidan) ro'yxati. Fayl Telegram kanalda saqlanadi —
// «Telegram» tugmasi kanaldagi xabarni ochadi. Bemorga biriktirilganda kanaldagi izoh ham shu bemor ismiga o'zgaradi.
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Box, Check, ScanLine, Search, Send, UserCheck, UserPlus } from 'lucide-react';
import { toast } from 'sonner';
import { useOrg } from '@/lib/auth';
import { http } from '@/lib/api';
import { useAction } from '@/lib/hooks';
import { dmy, fold, hm } from '@/lib/format';
import { Link } from '@/lib/router';
import { PatientPicker } from '@/components/PatientPicker';
import { Button, Card, Confirm, Empty, Modal, PageLoader, cx } from '@/components/ui';

export type ScanKind = 'scan' | 'cbct';
export interface ScanRow {
  id: string; kind: ScanKind; name: string; size_bytes: number; at: string; old: boolean;
  label: string | null; hint: string | null; sender: string | null; branch: string | null;
  patient_id: string | null; patient_name: string | null; card_number: string | null;
  status: 'sent' | 'queued' | 'failed'; link: string | null;
  suggest?: { id: string; full_name: string; card_number: string | null }[];
}

export const SCAN_KIND: Record<ScanKind, { title: string; icon: typeof ScanLine }> = {
  scan: { title: 'Skaner', icon: ScanLine },
  cbct: { title: '3D rentgen', icon: Box },
};

const size = (b: number) => (!b ? '' : b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(1)} GB` : b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
/** Agent yuborgan ism: «Eski skan · Ism · 19.11.2026» → «Ism». */
export const cleanLabel = (l: string | null) => (l ?? '').replace(/^eski skan\s*[·:—-]?\s*/i, '').replace(/\s*[·—-]\s*\d{1,2}\.\d{1,2}\.\d{2,4}\s*$/, '');
const fromText = (s: ScanRow) => (s.kind === 'cbct' ? s.hint : cleanLabel(s.label)) || null;

/** Kanaldagi xabarni ochish tugmasi (yoki holat). */
export function TgButton({ s, small }: { s: Pick<ScanRow, 'link' | 'status'>; small?: boolean }) {
  if (s.link) return (
    <a href={s.link} target="_blank" rel="noreferrer" title="Telegram kanalda ochish"
      className={cx('inline-flex flex-none items-center gap-1.5 rounded-lg bg-[#229ed9] font-medium !text-white no-underline hover:bg-[#1b8cc2]', small ? 'h-8 px-2.5 text-[13px]' : 'h-9 px-3 text-sm')}>
      <Send size={14} />Telegram
    </a>
  );
  if (s.status === 'queued') return <span className="text-sm whitespace-nowrap text-[#b45309]">Kanalga yuborilmoqda…</span>;
  if (s.status === 'failed') return <span className="text-sm whitespace-nowrap text-bad">Kanalga yuborilmadi</span>;
  return <span className="text-sm whitespace-nowrap text-faint" title="Bu fayl yangilanishdan oldin yuborilgan — kanalda nomi bo‘yicha qidiring">Kanalda</span>;
}

/** fresh — bulutcha: hali biriktirilmagan yangilari (takliflar bilan); aks holda — hammasi (Bemorlar bo'limi). */
export function ScanList({ kind, fresh }: { kind: ScanKind; fresh?: boolean }) {
  const { can } = useOrg();
  const qc = useQueryClient();
  const [q, setQ] = useState('');
  const [pick, setPick] = useState<ScanRow | null>(null);
  const [target, setTarget] = useState<{ s: ScanRow; id: string; name: string } | null>(null);
  const list = useQuery({ queryKey: ['scans', kind, fresh ? 'new' : 'all'], queryFn: () => http.get<ScanRow[]>(`/api/scans?kind=${kind}${fresh ? '&new=1' : ''}`), refetchInterval: 60_000 });
  const assign = useAction(({ id, pid }: { id: string; pid: string }) => http.post<{ edited: boolean; queued: boolean }>(`/api/scans/${id}/assign`, { patient_id: pid }), {
    onDone: (r) => {
      toast.success(`«${target?.name}» ga biriktirildi`, { description: r.edited ? 'Telegram kanaldagi izoh ham yangilandi' : r.queued ? 'Kanalga shu ism bilan boradi' : 'Kanaldagi eski xabar izohini o‘zgartirib bo‘lmadi' });
      setTarget(null);
      void qc.invalidateQueries({ queryKey: ['scans'] });
      void qc.invalidateQueries({ queryKey: ['capture'] });
    },
  });
  if (list.isLoading) return <PageLoader />;
  const editable = can('patients.edit');
  const all = list.data ?? [];
  const needle = fold(q.trim());
  const rows = needle ? all.filter((s) => fold(`${s.patient_name ?? ''} ${s.card_number ?? ''} ${fromText(s) ?? ''} ${s.name}`).includes(needle)) : all;
  const K = SCAN_KIND[kind];
  const H = 'h-10 border-b border-line px-2.5 text-left text-xs font-semibold whitespace-nowrap text-sub';
  const C = 'border-t border-line px-2.5 py-2 align-middle';

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <label className="relative flex min-w-[200px] flex-1 md:max-w-[340px]">
          <Search size={15} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-faint" />
          <input type="search" aria-label="Qidirish" placeholder="Bemor ismi, karta, fayl…" value={q} onChange={(e) => setQ(e.target.value)}
            className="h-9 w-full min-w-0 rounded-lg border border-line bg-white px-2 pl-8 text-sm outline-none focus:border-primary" />
        </label>
        <span className="text-sm text-sub">{rows.length} ta</span>
      </div>

      {kind === 'scan' && <ScanNotes />}

      {all.length === 0 ? (
        <Card><Empty icon={fresh ? <Check size={28} /> : <K.icon size={28} />}>
          {fresh ? `Hamma ${K.title.toLowerCase()}lar bemorlarga biriktirilgan` : kind === 'scan' ? 'Hali skan kelmagan. Rasm agenti skaner fayllarini (ZIP) yuborganda shu yerda ko‘rinadi.' : 'Hali 3D rentgen kelmagan. Telegram guruhiga tashlangan fayllar shu yerda ko‘rinadi.'}
        </Empty></Card>
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full border-collapse text-sm">
            <thead><tr>{['Bemor', 'Sana', 'Fayl', ''].map((h, i) => <th key={i} className={H}>{h}</th>)}</tr></thead>
            <tbody>
              {rows.map((s) => {
                const txt = fromText(s);
                return (
                  <tr key={s.id} className="hover:bg-surface">
                    <td className={cx(C, 'min-w-[220px]')}>
                      {s.patient_id ? (
                        <Link to={`/patients/${s.patient_id}?tab=docs`} className="font-medium text-primary-hover no-underline hover:underline">{s.patient_name}</Link>
                      ) : <span className="font-medium text-[#b45309]">Biriktirilmagan</span>}
                      {s.card_number && <span className="ml-1.5 text-xs text-sub">karta {s.card_number}</span>}
                      {s.old && <span className="ml-2 rounded bg-muted px-1.5 py-0.5 text-xs text-sub">eski</span>}
                      {txt && (!s.patient_id || fold(txt) !== fold(s.patient_name)) && <div className="text-xs text-sub" title={kind === 'cbct' ? 'Guruhdagi yozuv' : 'Skanerdagi ism'}>✍️ {txt}</div>}
                    </td>
                    <td className={cx(C, 'whitespace-nowrap')}>{dmy(s.at)} <span className="text-sub">{hm(s.at)}</span></td>
                    <td className={cx(C, 'text-sub')}>
                      <span className="break-all">{s.name}</span>
                      <span className="whitespace-nowrap text-faint">{size(s.size_bytes) && ` · ${size(s.size_bytes)}`}{s.branch ? ` · ${s.branch}` : ''}{s.sender ? ` · ${s.sender}` : ''}</span>
                    </td>
                    <td className={cx(C, 'text-right')}>
                      <div className="flex flex-wrap items-center justify-end gap-1.5">
                        {editable && !s.patient_id && (s.suggest ?? []).map((p) => (
                          <Button key={p.id} size="sm" variant="soft" onClick={() => setTarget({ s, id: p.id, name: p.full_name })} title="Taklif: ism bo‘yicha">
                            <UserCheck size={15} /><span className="max-w-[180px] truncate">{p.full_name}</span>
                          </Button>
                        ))}
                        {editable && (
                          <Button size="sm" variant={s.patient_id ? 'outline' : 'primary'} onClick={() => setPick(s)}>
                            <UserPlus size={15} />{s.patient_id ? 'O‘zgartirish' : 'Biriktirish'}
                          </Button>
                        )}
                        <TgButton s={s} small />
                      </div>
                    </td>
                  </tr>
                );
              })}
              {rows.length === 0 && <tr><td colSpan={4} className="p-8 text-center text-sub">Topilmadi.</td></tr>}
            </tbody>
          </table>
        </Card>
      )}

      {pick && (
        <Modal open onClose={() => setPick(null)} title={`${K.title}: ${pick.name} — qaysi bemorga?`} width={520}>
          <div className="min-h-[320px]">
            {fromText(pick) && <p className="mt-0 text-sm text-sub">✍️ {fromText(pick)}</p>}
            <PatientPicker value={null} autoFocus onChange={(p) => { if (p) { setTarget({ s: pick, id: p.id, name: p.full_name }); setPick(null); } }} />
          </div>
        </Modal>
      )}
      <Confirm open={!!target} yes="Ha, biriktirilsin" loading={assign.isPending} onNo={() => setTarget(null)}
        onYes={() => target && assign.mutate({ id: target.s.id, pid: target.id })}
        text={<>{K.title} <b>{target?.s.name}</b> — <b>{target?.name}</b> ga biriktirilsinmi?<br /><span className="text-sm text-sub">Telegram kanaldagi izoh ham shu ism va heshteg bilan yangilanadi.</span></>} />
    </div>
  );
}

/** Bemor kartasi → Hujjatlar: biriktirilgan skan va 3D rentgenlar (fayl Telegram kanalda). */
export function PatientScans({ patientId }: { patientId: string }) {
  const q = useQuery({ queryKey: ['scans', 'patient', patientId], queryFn: () => http.get<ScanRow[]>(`/api/patients/${patientId}/scans`) });
  const rows = q.data ?? [];
  if (!rows.length) return null;
  return (
    <Card className="flex flex-col p-1">
      {rows.map((s) => {
        const K = SCAN_KIND[s.kind];
        return (
          <div key={s.id} className="flex flex-wrap items-center gap-3 rounded-lg px-3 py-2 hover:bg-surface">
            <span className="grid h-10 w-10 flex-none place-items-center rounded-lg bg-primary-soft text-primary"><K.icon size={20} /></span>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="font-medium">{K.title} <span className="font-normal text-sub">· {dmy(s.at)} {hm(s.at)}</span></span>
              <span className="truncate text-xs text-sub">{s.name}{size(s.size_bytes) && ` · ${size(s.size_bytes)}`}</span>
            </span>
            <TgButton s={s} small />
          </div>
        );
      })}
    </Card>
  );
}

interface Note { id: string; order_no: string; label: string | null; at: string; branch: string | null; link: string | null }

/** Skaner dasturida skan qilingan, lekin ZIP eksport qilinmagan ishlar (agent 15 daqiqadan keyin eslatadi). */
function ScanNotes() {
  const q = useQuery({ queryKey: ['scans', 'notes'], queryFn: () => http.get<Note[]>('/api/scan-notes'), refetchInterval: 60_000 });
  const rows = q.data ?? [];
  if (!rows.length) return null;
  return (
    <Card className="flex flex-col gap-1 border-[#f59e0b] bg-[#fffbeb] p-3">
      <b className="flex items-center gap-2 text-[#b45309]"><AlertTriangle size={17} /> Eksport qilinmagan ({rows.length})</b>
      <span className="text-xs text-sub">Skaner dasturida skan qilingan, lekin «Export» bosilmagan — ZIP fayl hali kelmagan. Skanerda eksport qiling.</span>
      {rows.map((n) => (
        <div key={n.id} className="flex flex-wrap items-center gap-2 border-t border-[#fde68a] pt-1.5 text-sm">
          <span className="font-medium">{cleanLabel(n.label) || 'Ismsiz'}</span>
          <span className="text-sub">· {dmy(n.at)} {hm(n.at)}{n.branch ? ` · ${n.branch}` : ''} · <span className="text-faint">{n.order_no}</span></span>
          <span className="flex-1" />
          {n.link && <TgButton s={{ link: n.link, status: 'sent' }} small />}
        </div>
      ))}
    </Card>
  );
}
