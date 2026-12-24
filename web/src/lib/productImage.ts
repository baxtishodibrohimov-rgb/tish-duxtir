// Tovar rasmi: tovarni bosib Ctrl+V — rasm darhol yuklanadi (oynaga kirmasdan).
import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { http } from './api';
import { productImageUrl } from '@/components/ProductThumb';
import type { Product } from './types';

const MAX = 1000;   // kartochkaga shu yetadi; katta skrinshotlar omborni sekinlashtirmasin

/** Rasmni kichraytirib JPEG qiladi. Brauzer ocholmasa — asl fayl ketadi, server o'zi tekshiradi. */
async function shrink(file: Blob): Promise<Blob> {
  try {
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, MAX / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k));
    const g = c.getContext('2d')!;
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);   // shaffof fon qora bo'lib qolmasin
    g.drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close();
    return await new Promise<Blob | null>((r) => c.toBlob(r, 'image/jpeg', 0.88)) ?? file;
  } catch { return file; }
}

export async function uploadProductImage(id: string, file: Blob) {
  const fd = new FormData();
  const b = await shrink(file);
  fd.append('file', b, b.type === 'image/jpeg' ? 'rasm.jpg' : 'rasm');
  return http.post<{ image_path: string }>(`/api/products/${id}/image`, fd);
}

const editable = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));

/** Ctrl+V dagi rasm. Yozuv maydoniga matn qo'yilayotgan bo'lsa — aralashmaydi (null). */
function pastedImage(e: ClipboardEvent): { file: File | null } | null {
  const file = Array.from(e.clipboardData?.files ?? []).find((f) => f.type.startsWith('image/')) ?? null;
  if (editable(e.target) && (!file || e.clipboardData?.getData('text/plain'))) return null;
  return { file };
}

/** Ochiq oynada Ctrl+V: rasmni beradi (tovar oynasi uchun). */
export function usePasteImage(onImage: (f: File) => void) {
  const cb = useRef(onImage); cb.current = onImage;
  useEffect(() => {
    const h = (e: ClipboardEvent) => { const p = pastedImage(e); if (p?.file) { e.preventDefault(); cb.current(p.file); } };
    document.addEventListener('paste', h);
    return () => document.removeEventListener('paste', h);
  }, []);
}

/** Tovarni tanlash va unga rasm qo'yish. off — ustida oyna ochiq yoki huquq yo'q. */
export function useProductPaste(products: Map<string, Product>, off: boolean) {
  const qc = useQueryClient();
  const [sel, setSel] = useState<string | null>(null);
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const mark = (id: string, on: boolean) => setBusy((s) => { const n = new Set(s); if (on) n.add(id); else n.delete(id); return n; });

  const upload = useCallback(async (p: Product, file: Blob) => {
    mark(p.id, true);
    try {
      // Eski rasm serverdan o'chadi — «Qaytarish» uchun oldin olib qo'yamiz.
      const url = productImageUrl(p.id, p.image_path);
      const old = url ? await fetch(url).then((r) => (r.ok ? r.blob() : null)).catch(() => null) : null;
      await uploadProductImage(p.id, file);
      await qc.invalidateQueries({ queryKey: ['products'] });
      const undo = async () => {
        try {
          if (old) await uploadProductImage(p.id, old); else await http.del(`/api/products/${p.id}/image`);
          await qc.invalidateQueries({ queryKey: ['products'] });
          toast.success('Rasm qaytarildi');
        } catch (e) { toast.error((e as Error).message); }
      };
      toast.success(`${p.name}: rasm qo‘yildi`, !url || old ? { duration: 8000, action: { label: 'Qaytarish', onClick: () => void undo() } } : undefined);
    } catch (e) { toast.error(`${p.name}: ${(e as Error).message}`); } finally { mark(p.id, false); }
  }, [qc]);

  /** iPad / telefon: klaviatura yo'q bo'lsa «Joylash» tugmasi. */
  const pasteButton = async (p: Product) => {
    try {
      for (const it of await navigator.clipboard.read()) {
        const t = it.types.find((x) => x.startsWith('image/'));
        if (t) { await upload(p, await it.getType(t)); return; }
      }
      toast.error('Nusxalangan rasm yo‘q. Avval rasmni nusxalang');
    } catch { toast.error('Brauzer nusxalangan rasmni bermadi. Ctrl+V bosing yoki «Fayl»ni tanlang'); }
  };

  const cur = useRef({ sel, products, upload }); cur.current = { sel, products, upload };
  useEffect(() => {
    if (off) return;
    const onPaste = (e: ClipboardEvent) => {
      const got = pastedImage(e);
      if (!got) return;
      const { sel: id, products: map, upload: up } = cur.current;
      const p = id ? map.get(id) : undefined;
      if (!got.file) { if (p) toast.error('Nusxalangan rasm yo‘q. Rasm ustida o‘ng tugma → «Rasmni nusxalash»'); return; }
      e.preventDefault();
      if (p) void up(p, got.file); else toast.info('Avval tovarni bir marta bosing, keyin Ctrl+V');
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setSel(null); };
    document.addEventListener('paste', onPaste); document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('paste', onPaste); document.removeEventListener('keydown', onKey); };
  }, [off]);

  return { sel, setSel, busy, upload, pasteButton };
}
