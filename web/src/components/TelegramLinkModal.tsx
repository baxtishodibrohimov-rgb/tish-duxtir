import type { ReactNode } from 'react';
import { Copy } from 'lucide-react';
import { Button, Modal } from './ui';

/** Bir martalik t.me havolasi: ochib «Start» bosilsa Telegram ulanadi. */
export function TelegramLinkModal({ url, text, onClose }: { url: string; text: ReactNode; onClose: () => void }) {
  return (
    <Modal open onClose={onClose} title="Telegramni ulash" width={480} footer={<Button variant="primary" onClick={onClose}>Tayyor</Button>}>
      <div className="flex flex-col gap-3 text-sm">
        <p className="m-0">{text}</p>
        <div className="flex gap-2">
          <input readOnly value={url} aria-label="Havola" onFocus={(e) => e.target.select()} className="h-10 min-w-0 flex-1 rounded-lg border border-line bg-surface px-2 text-sm" />
          <Button onClick={() => void navigator.clipboard?.writeText(url)}><Copy size={14} /> Nusxa</Button>
        </div>
        <a href={url} target="_blank" rel="noreferrer" className="self-start font-medium">Telegramda ochish →</a>
        <span className="text-xs text-sub">Havola 7 kun amal qiladi va faqat bir marta ishlaydi.</span>
      </div>
    </Modal>
  );
}
