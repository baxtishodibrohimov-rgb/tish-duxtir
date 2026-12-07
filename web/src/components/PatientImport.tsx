import { useMemo, useState } from 'react';
import { unzipSync, strFromU8 } from 'fflate';
import { useQueryClient } from '@tanstack/react-query';
import { FileSpreadsheet, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { useOrg } from '@/lib/auth';
import { http } from '@/lib/api';
import { useAction } from '@/lib/hooks';
import { Button, Modal, Textarea, cx } from './ui';

/** .xlsx faylning birinchi varag'idan qatorlar: har qatordagi matnli kataklar bo'sh joy bilan birlashtiriladi. */
function readXlsx(buf: ArrayBuffer): string[] {
  const z = unzipSync(new Uint8Array(buf));
  const dec = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
  const shared = z['xl/sharedStrings.xml']
    ? [...strFromU8(z['xl/sharedStrings.xml']).matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => dec([...m[1]!.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join('')))
    : [];
  const sheetName = Object.keys(z).filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/.test(k)).sort()[0];
  if (!sheetName) return [];
  const xml = strFromU8(z[sheetName]!);
  const out: string[] = [];
  for (const row of xml.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
    const cells: string[] = [];
    for (const c of row[1]!.matchAll(/<c([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = c[1] ?? '', body = c[2] ?? '';
      const t = /\bt="([^"]+)"/.exec(attrs)?.[1];
      let v = '';
      if (t === 's') v = shared[Number(/<v>([^<]*)<\/v>/.exec(body)?.[1])] ?? '';
      else if (t === 'inlineStr') v = dec([...body.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((x) => x[1]).join(''));
      else if (t === 'str') v = dec(/<v>([^<]*)<\/v>/.exec(body)?.[1] ?? '');
      // raqamli kataklar (tartib raqami, telefon) — ism emas, tashlab ketiladi
      if (v.trim() && /\p{L}/u.test(v)) cells.push(v.trim());
    }
    if (cells.length) out.push(cells.join(' '));
  }
  return out;
}

const clean = (s: string) => s.replace(/^\s*\d+[.)]?\s+/, '').replace(/\s+/g, ' ').trim();
const isHeader = (s: string) => /^(№\s*)?(f\.?\s*i\.?\s*(sh\.?|o\.?)?|familiya|ism|bemor|ism\s+familiya|familiya\s+ism|ф\.?и\.?о\.?)(\b|$)/i.test(s) && s.split(' ').length <= 4;

/** Bemorlar → "Ro'yxatdan qo'shish": Excel fayl yoki nusxa-ko'chirilgan ro'yxat (har qatorda "Familiya Ism"). */
export function PatientImport({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { branch } = useOrg();
  const qc = useQueryClient();
  const [text, setText] = useState('');
  const [off, setOff] = useState<Set<number>>(new Set());
  const [result, setResult] = useState<{ added: number; skipped: string[] } | null>(null);
  const names = useMemo(() => text.split(/\r?\n/).map(clean).filter((s) => s && /\p{L}/u.test(s)), [text]);
  const chosen = names.filter((n, i) => !off.has(i) && !isHeader(n));
  const save = useAction(() => http.post<{ added: number; skipped: string[] }>('/api/patients/import', { branch_id: branch.id, names: chosen }), {
    onDone: (r) => { setResult(r); setText(''); setOff(new Set()); void qc.invalidateQueries({ queryKey: ['patients'] }); toast.success(`${r.added} ta bemor qo‘shildi`); },
  });
  const onFile = async (f: File | undefined) => {
    if (!f) return;
    try {
      const lines = /\.xlsx$/i.test(f.name) ? readXlsx(await f.arrayBuffer()) : (await f.text()).split(/\r?\n/).map((l) => l.split(/[;\t,]/).filter((x) => /\p{L}/u.test(x)).join(' '));
      if (!lines.length) { toast.error('Faylda ism topilmadi'); return; }
      setText(lines.join('\n')); setOff(new Set()); setResult(null);
    } catch { toast.error('Faylni o‘qib bo‘lmadi. .xlsx yoki .csv fayl tanlang'); }
  };
  const close = () => { setText(''); setOff(new Set()); setResult(null); onClose(); };
  const toggle = (i: number) => setOff((s) => { const n = new Set(s); if (n.has(i)) n.delete(i); else n.add(i); return n; });

  return (
    <Modal open={open} onClose={close} title="Bemorlarni ro‘yxatdan qo‘shish" width={640}
      footer={result ? <Button variant="primary" onClick={close}>Yopish</Button> : <>
        <Button variant="ghost" onClick={close}>Bekor qilish</Button>
        <Button variant="primary" disabled={!chosen.length} loading={save.isPending} onClick={() => save.mutate(undefined)}>{chosen.length} ta bemorni qo‘shish</Button>
      </>}>
      {result ? (
        <div className="flex flex-col gap-2 text-sm">
          <p className="m-0 text-base"><b>{result.added}</b> ta bemor qo‘shildi ({branch.name}).</p>
          {result.skipped.length > 0 && <>
            <p className="m-0 text-sub">Bazada allaqachon bor — qo‘shilmadi ({result.skipped.length} ta):</p>
            <div className="max-h-[200px] overflow-y-auto rounded-lg border border-line bg-surface p-2">{result.skipped.map((n) => <div key={n}>{n}</div>)}</div>
          </>}
          <p className="m-0 text-sub">Status, telefon va chaqirish sanasini har bir bemor kartasida qo‘yasiz.</p>
        </div>
      ) : (
        <div className="flex flex-col gap-3 text-sm">
          <p className="m-0 text-sub">Excel fayl tanlang yoki ro‘yxatni nusxa olib quyiga qo‘ying — <b>har qatorda bitta bemor</b> («Familiya Ism»).
            Birinchi so‘z familiya, ikkinchisi ism deb yoziladi. Bazada bor ism qayta qo‘shilmaydi. Bemorlar «{branch.name}» filialiga yoziladi.</p>
          <label className="inline-flex h-10 w-fit cursor-pointer items-center gap-2 rounded-lg border border-[#16a34a]/40 bg-white px-3 font-medium text-[#15803d] hover:bg-[#f0fdf4]">
            <FileSpreadsheet size={18} /> Excel fayl tanlash
            <input type="file" accept=".xlsx,.csv,.txt" className="hidden" onChange={(e) => { void onFile(e.target.files?.[0]); e.target.value = ''; }} />
          </label>
          <Textarea value={text} onChange={(e) => { setText(e.target.value); setOff(new Set()); }} rows={names.length ? 4 : 8}
            placeholder={'Aliyev Vali\nKarimova Dilnoza\n…'} aria-label="Bemorlar ro‘yxati" />
          {names.length > 0 && (
            <div className="flex flex-col overflow-hidden rounded-lg border border-line">
              <div className="flex items-center gap-2 bg-surface px-3 py-1.5 text-xs text-sub"><Upload size={14} /> Qo‘shiladi: <b className="text-fg">{chosen.length}</b> ta · belgini olib, keraksizini chiqaring</div>
              <div className="max-h-[300px] overflow-y-auto">
                {names.map((n, i) => {
                  const head = isHeader(n), on = !off.has(i) && !head;
                  const [last, first, ...mid] = n.split(' ');
                  return (
                    <label key={i} className={cx('flex cursor-pointer items-center gap-2.5 border-t border-line px-3 py-1.5 first:border-t-0', !on && 'opacity-45')}>
                      <input type="checkbox" checked={on} disabled={head} onChange={() => toggle(i)} />
                      <span className="w-8 text-right text-xs text-sub tabular-nums">{i + 1}</span>
                      <span className="flex-1"><b>{last}</b> {first ?? ''} {mid.join(' ')}</span>
                      {head && <span className="text-xs text-sub">sarlavha</span>}
                      {!first && !head && <span className="text-xs text-warn">faqat bitta so‘z</span>}
                    </label>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
