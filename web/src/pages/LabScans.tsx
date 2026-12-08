import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Search, Send } from 'lucide-react';
import { useOrg } from '@/lib/auth';
import { http } from '@/lib/api';
import { dmyhm, fold } from '@/lib/format';
import { Card, PageLoader, cx } from '@/components/ui';

type Scan = {
  id: string; label: string | null; card_number: string | null; name: string; size_bytes: number; created_at: string; taken_at: string | null;
  old: boolean; status: 'sent' | 'queued' | 'failed'; link: string | null;
};

const mb = (b: number) => (b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

/** Laboratoriya → Skanerlar: agent yuborgan skaner fayllari (ZIP). Fayl Telegram kanalda — tugma o'sha xabarni ochadi. */
export function LabScans() {
  const { branch } = useOrg();
  const [q, setQ] = useState('');
  const list = useQuery({ queryKey: ['lab', 'scans', branch.id], queryFn: () => http.get<Scan[]>(`/api/lab/scans?branch_id=${branch.id}`), refetchInterval: 60_000 });
  if (list.isLoading) return <PageLoader />;
  const all = list.data ?? [];
  const needle = fold(q.trim());
  const rows = needle ? all.filter((s) => fold(`${s.label ?? ''} ${s.name}`).includes(needle)) : all;
  const H = 'h-10 border-b border-line px-2.5 text-left text-xs font-semibold whitespace-nowrap text-sub';
  const C = 'border-t border-line px-2.5 py-2';

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <label className="relative flex min-w-[180px] flex-1 md:max-w-[320px]">
          <Search size={15} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-faint" />
          <input aria-label="Qidirish" placeholder="Bemor ismi…" value={q} onChange={(e) => setQ(e.target.value)}
            className="h-9 w-full min-w-0 rounded-lg border border-line bg-white px-2 pl-8 text-sm" />
        </label>
        <span className="text-sm text-sub">{rows.length} ta skan</span>
      </div>

      {all.length === 0 ? (
        <Card className="p-8 text-center text-sm text-sub">
          Hali skan kelmagan. Rasm agenti skaner fayllarini (ZIP) yuborganda shu yerda ko‘rinadi.
        </Card>
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full border-collapse text-sm">
            <thead><tr>{['Bemor', 'Qachon qo‘shilgan', 'Fayl', ''].map((h, i) => <th key={i} className={H}>{h}</th>)}</tr></thead>
            <tbody>
              {rows.map((s) => (
                <tr key={s.id} className="hover:bg-surface">
                  <td className={C}>
                    <span className="font-medium">{s.label?.replace(/^eski skan\s*[·:—-]?\s*/i, '').replace(/\s*[·—-]\s*\d{1,2}\.\d{1,2}\.\d{2,4}\s*$/, '') || <span className="text-faint">ismsiz</span>}</span>
                    {s.card_number && <span className="ml-1.5 text-xs text-sub">karta {s.card_number}</span>}
                    {s.old && <span className="ml-2 rounded bg-muted px-1.5 py-0.5 text-xs text-sub">eski</span>}
                  </td>
                  <td className={cx(C, 'whitespace-nowrap')}>
                    {dmyhm(s.taken_at ?? s.created_at)}
                  </td>
                  <td className={cx(C, 'text-sub')}><span className="break-all">{s.name}</span> <span className="whitespace-nowrap text-faint">· {mb(s.size_bytes)}</span></td>
                  <td className={cx(C, 'text-right whitespace-nowrap')}>
                    {s.link ? (
                      <a href={s.link} target="_blank" rel="noreferrer"
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#229ed9] px-3 text-sm font-medium text-white hover:bg-[#1b8cc2]">
                        <Send size={14} />Telegramdan topish
                      </a>
                    ) : s.status === 'queued' ? (
                      <span className="text-sm text-[#b45309]">Yuborilmoqda…</span>
                    ) : s.status === 'failed' ? (
                      <span className="text-sm text-bad">Yuborilmadi</span>
                    ) : (
                      <span className="text-sm text-faint" title="Bu skan yangilanishdan oldin yuborilgan — kanalda nomi bo‘yicha qidiring">Kanalda</span>
                    )}
                  </td>
                </tr>
              ))}
              {rows.length === 0 && <tr><td colSpan={4} className="p-8 text-center text-sub">Topilmadi.</td></tr>}
            </tbody>
          </table>
        </Card>
      )}
    </>
  );
}
