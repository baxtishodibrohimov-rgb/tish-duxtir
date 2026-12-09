// Bemor kartasi tepasidagi «Status» tugmasi: bosilganda oddiy statuslar va eslatish (1/3/6/12 oy) shu yerning o'zida belgilanadi.
import { useState } from 'react';
import { Tag } from 'lucide-react';
import { db } from '@/lib/api';
import { useAction, useList } from '@/lib/hooks';
import type { Patient, PatientStatus } from '@/lib/types';
import { Modal, cx } from '@/components/ui';

export function StatusChip({ s, on, onClick, disabled }: { s: PatientStatus; on: boolean; onClick?: () => void; disabled?: boolean }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick} disabled={disabled}
      className={cx('inline-flex h-[30px] items-center gap-1.5 rounded-full border px-2.5 text-[13px] disabled:opacity-60', on ? 'font-medium text-fg' : 'border-line bg-white text-sub')}
      style={on ? { borderColor: s.color, background: `${s.color}1a` } : undefined}>
      <span className="h-2 w-2 rounded-full" style={{ background: s.color }} />{s.name}
    </button>
  );
}

export function StatusButton({ p, canEdit }: { p: Patient; canEdit: boolean }) {
  const [open, setOpen] = useState(false);
  const st = useList<PatientStatus>('patient_statuses');
  const all = st.data ?? [];
  const mine = all.filter((s) => p.status_ids.includes(s.id));
  const manual = all.filter((s) => s.kind === 'manual');
  const rem = all.filter((s) => s.kind === 'reminder');
  const remIds = new Set(rem.map((s) => s.id));
  const save = useAction((ids: string[]) => db.update('patients', p.id, { status_ids: ids }), { invalidate: ['patients'] });
  const toggle = (s: PatientStatus) => {
    const on = p.status_ids.includes(s.id);
    // Eslatish statusi bittadan: yangisi tanlansa eskisi olinadi.
    save.mutate(on ? p.status_ids.filter((x) => x !== s.id) : [...(s.kind === 'reminder' ? p.status_ids.filter((x) => !remIds.has(x)) : p.status_ids), s.id]);
  };
  return (
    <>
      <button type="button" onClick={() => canEdit && setOpen(true)} title={canEdit ? 'Statusni o‘zgartirish' : 'Status'}
        className={cx('flex max-w-[340px] flex-wrap items-center gap-1 rounded-md border border-line px-2 py-1 text-sm', canEdit ? 'hover:border-primary' : 'cursor-default')}>
        {mine.length === 0 && <span className="inline-flex items-center gap-1.5 text-sub"><Tag size={15} /> Status</span>}
        {mine.map((s) => (
          <span key={s.id} className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium" style={{ background: `${s.color}1f`, color: s.color }}>
            <span className="h-1.5 w-1.5 rounded-full" style={{ background: s.color }} />{s.name}
          </span>
        ))}
      </button>
      {open && (
        <Modal open onClose={() => setOpen(false)} title={`Status: ${p.full_name}`} width={520}>
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <b className="text-sm">Bemor statusi</b>
              <div className="flex flex-wrap gap-1.5">
                {manual.map((s) => <StatusChip key={s.id} s={s} on={p.status_ids.includes(s.id)} onClick={() => toggle(s)} disabled={save.isPending} />)}
                {manual.length === 0 && <span className="text-[13px] text-sub">Statuslar Sozlamalar → Bemor statuslari bo‘limida qo‘shiladi.</span>}
              </div>
            </div>
            {rem.length > 0 && (
              <div className="flex flex-col gap-2">
                <b className="text-sm">Eslatish <span className="font-normal text-sub">— oxirgi tashrifdan shuncha vaqt o‘tgach «Bemor chaqirish» ro‘yxatiga tushadi</span></b>
                <div className="flex flex-wrap gap-1.5">
                  {rem.map((s) => <StatusChip key={s.id} s={s} on={p.status_ids.includes(s.id)} onClick={() => toggle(s)} disabled={save.isPending} />)}
                </div>
              </div>
            )}
            <span className="text-xs text-sub">Bosilishi bilan saqlanadi.</span>
          </div>
        </Modal>
      )}
    </>
  );
}
