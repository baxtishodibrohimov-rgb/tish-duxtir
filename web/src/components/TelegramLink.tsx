import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Copy, Send, Unlink } from 'lucide-react';
import { useOrg } from '@/lib/auth';
import { http } from '@/lib/api';
import { useAction, useList } from '@/lib/hooks';
import type { Counterparty } from '@/lib/types';
import { Button, Modal } from './ui';

/**
 * Kontragent kartasidagi Telegram: ulangan bo'lsa — nomi va "uzish", aks holda "Telegramni ulash" (bir martalik havola).
 * Ulangandan keyin pul berilganda bot xabar va Excel hisobot yuboradi.
 */
export function TelegramLink({ cpId }: { cpId: string }) {
  const { can } = useOrg();
  const st = useQuery({ queryKey: ['telegram', 'status'], queryFn: () => http.get<{ enabled: boolean; bot: string | null }>('/api/telegram/status'), staleTime: 60_000 });
  const cp = useList<Counterparty & { telegram_chat_id: number | null; telegram_name: string | null }>('counterparties', { id: cpId });
  const [url, setUrl] = useState<string | null>(null);
  const gen = useAction(() => http.post<{ url: string }>(`/api/counterparties/${cpId}/telegram`), { onDone: (r) => setUrl(r.url) });
  const unlink = useAction(() => http.del(`/api/counterparties/${cpId}/telegram`), { invalidate: ['counterparties'], success: 'Telegram uzildi' });
  const k = cp.data?.[0];
  if (!st.data?.enabled || !k || !can('cashbox.edit')) return null;
  const BTN = 'inline-flex h-9 items-center gap-1.5 rounded-lg border px-3 text-sm';
  return (
    <>
      {k.telegram_chat_id ? (
        <span className={`${BTN} border-[#bae6fd] bg-[#f0f9ff] text-[#0369a1]`} title="Pul berilganda va shifokorga har kuni kassa yopilganda shu Telegramga hisobot boradi">
          <Send size={14} /> {k.telegram_name ?? 'Telegram ulangan'}
          <button type="button" onClick={() => { if (confirm('Telegram uzilsinmi?')) unlink.mutate(undefined); }} aria-label="Telegramni uzish" title="Uzish" className="ml-1 text-sub hover:text-bad"><Unlink size={14} /></button>
        </span>
      ) : (
        <button type="button" disabled={gen.isPending} onClick={() => gen.mutate(undefined)} className={`${BTN} border-[#38bdf8] bg-white text-[#0284c7] hover:bg-[#f0f9ff]`}><Send size={14} /> Telegramni ulash</button>
      )}
      {url && (
        <Modal open onClose={() => { setUrl(null); void cp.refetch(); }} title="Telegramni ulash" width={480}
          footer={<Button variant="primary" onClick={() => { setUrl(null); void cp.refetch(); }}>Tayyor</Button>}>
          <div className="flex flex-col gap-3 text-sm">
            <p className="m-0">Shu havolani <b>{k.name}</b>ga yuboring (yoki uning telefonida oching). U havolani bosib, botda <b>«Start»</b>ni bossa — ulanadi.</p>
            <div className="flex gap-2">
              <input readOnly value={url} aria-label="Havola" onFocus={(e) => e.target.select()} className="h-10 min-w-0 flex-1 rounded-lg border border-line bg-surface px-2 text-sm" />
              <Button onClick={() => void navigator.clipboard?.writeText(url)}><Copy size={14} /> Nusxa</Button>
            </div>
            <a href={url} target="_blank" rel="noreferrer" className="self-start font-medium">Telegramda ochish →</a>
            <span className="text-xs text-sub">Havola 7 kun amal qiladi va faqat bir marta ishlaydi.</span>
          </div>
        </Modal>
      )}
    </>
  );
}
