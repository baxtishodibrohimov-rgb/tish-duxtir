import { Camera, Images, Square } from 'lucide-react';
import { useOrg } from '@/lib/auth';
import { useCapture } from '@/lib/capture';
import { Link, useLocation } from '@/lib/router';
import { hm } from '@/lib/format';
import { cx } from './ui';

/** Sahifa tepasidagi yozuv: "Rasm olinmoqda: bemor" va "Kelgan rasmlar" (bemorga biriktirilmagan). */
export function CaptureBar() {
  const { can } = useOrg();
  const { data, stop } = useCapture();
  const { path } = useLocation();
  if (!data?.agents) return null;
  const s = data.session;
  const showInbox = data.inbox > 0 && path !== '/capture';
  if (!s && !showInbox) return null;
  return (
    <div className={cx('sticky top-0 z-30 flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1.5 text-sm print:hidden', s ? 'bg-[#065f46] text-white' : 'bg-warn-soft text-[#7c2d12]')}>
      {s && <>
        <span className="relative flex h-2.5 w-2.5 flex-none"><span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[#6ee7b7] opacity-75" /><span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-[#34d399]" /></span>
        <Camera size={16} className="flex-none" />
        <span className="min-w-0">Rasm olinmoqda: <Link to={`/patients/${s.patient_id}?tab=docs`} className="font-semibold !text-white underline-offset-2 hover:underline">{s.patient_name || 'Ismsiz'}</Link>
          <span className="opacity-80"> · {hm(s.started_at)} dan · {s.xray} rentgen · {s.photo} foto</span></span>
        {data.online === 0 && <span className="rounded bg-white/15 px-1.5 text-xs">agent hozir aloqada emas</span>}
        <span className="flex-1" />
        {can('patients.edit') && <button type="button" disabled={stop.isPending} onClick={() => stop.mutate()}
          className="inline-flex h-7 items-center gap-1.5 rounded-md bg-white px-3 text-[13px] font-medium text-[#065f46] hover:bg-[#ecfdf5]"><Square size={12} className="fill-current" />Tugatish</button>}
      </>}
      {showInbox && <Link to="/capture" className={cx('inline-flex items-center gap-1.5 no-underline', s ? '!text-white' : '!text-[#7c2d12]')}>
        <Images size={16} /> Kelgan rasmlar: <b>{data.inbox}</b> ta bemorga biriktirilmagan</Link>}
    </div>
  );
}

/** Bemor kartasidagi tugma: "Rasm olish" / "Tugatish". Agent ulanmagan bo'lsa ko'rinmaydi. */
export function CaptureButton({ patientId }: { patientId: string }) {
  const { can } = useOrg();
  const { data, start, stop } = useCapture();
  if (!data?.agents || !can('patients.edit')) return null;
  const mine = data.session?.patient_id === patientId;
  return (
    <button type="button" disabled={start.isPending || stop.isPending} onClick={() => (mine ? stop.mutate() : start.mutate(patientId))}
      title={mine ? 'Rasm olishni tugatish' : 'Shu vaqtdan olingan rentgen va foto shu bemorga tushadi'}
      className={cx('inline-flex h-9 items-center gap-1.5 rounded-md px-3 text-sm font-medium text-white', mine ? 'bg-[#065f46] hover:bg-[#064e3b]' : 'bg-primary hover:bg-primary-hover')}>
      {mine ? <><Square size={13} className="fill-current" /> Tugatish ({data.session!.xray + data.session!.photo})</> : <><Camera size={16} /> Rasm olish</>}
    </button>
  );
}
