import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { http } from '@/lib/api';
import { useAction } from '@/lib/hooks';
import { dmyhm } from '@/lib/format';
import { Link } from '@/lib/router';
import { Button, Modal } from '@/components/ui';

const KIND = { status: 'Status', history: 'Davolash tarixi', recall: 'Chaqirish sanasi', visit: 'Qabul', edit: 'Karta tahriri', create: 'Yangi karta' };
interface Row { id: string; patient_id: string; full_name: string; kind: keyof typeof KIND; summary: string; who: string; created_at: string; reverted_at: string | null; gone: boolean }

/** Claude bemor kartalariga yozganlari (status, davolash tarixi, chaqirish sanasi, qabul, karta) va ularni bekor qilish. Yozuv bo'lmasa — ko'rinmaydi. */
export function ClaudeLog() {
  const [open, setOpen] = useState(false);
  const q = useQuery({ queryKey: ['patients', 'claude-log'], queryFn: () => http.get<Row[]>('/api/mcp-patient-log') });
  const back = useAction((id: string) => http.post(`/api/mcp-patient-log/${id}/revert`), { invalidate: ['patients', 'patient-history', 'visits'], success: 'Bekor qilindi' });
  const list = q.data ?? [];
  if (!list.length) return null;
  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)}>Claude yozuvlari</Button>
      {open && (
        <Modal open onClose={() => setOpen(false)} title="Claude yozuvlari" width={720} footer={<Button onClick={() => setOpen(false)}>Yopish</Button>}>
          <ul className="m-0 flex list-none flex-col p-0">
            {list.map((x) => (
              <li key={x.id} className="flex items-start gap-3 border-t border-line py-2.5 first:border-t-0">
                <div className="min-w-0 flex-1">
                  <Link to={`/patients/${x.patient_id}`} className="text-sm font-semibold">{x.full_name}</Link>
                  <p className="m-0 line-clamp-6 text-sm break-words whitespace-pre-wrap">{x.summary}</p>
                  <span className="text-xs text-sub">{KIND[x.kind]} · {dmyhm(x.created_at)} · {x.who}</span>
                </div>
                {x.reverted_at ? <span className="text-xs text-sub">Bekor qilingan</span> : x.gone ? <span className="text-xs text-sub">O‘chirilgan</span>
                  : <Button size="sm" disabled={back.isPending} aria-label={`${x.full_name}: bekor qilish`} onClick={() => back.mutate(x.id)}>Bekor qilish</Button>}
              </li>
            ))}
          </ul>
        </Modal>
      )}
    </>
  );
}
