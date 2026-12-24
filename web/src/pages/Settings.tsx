import { useEffect, useRef, useState, type ReactNode } from 'react';
import { BellRing, Camera, Download, Menu, Palette, Pencil, Plus, Trash2, Eye, EyeOff, User, Users, Tag, ListOrdered, Building2, CalendarDays, Banknote, BookOpen } from 'lucide-react';
import { CAT_ICONS, CatIconSvg } from '@/components/WorksWizard';
import { WorkMaterials } from '@/components/WorkMaterials';
import { RecallSettings } from './RecallSettings';
import { TelegramLinkModal } from '@/components/TelegramLinkModal';
import { AgentSettings } from './AgentSettings';
import { UpdateSettings } from './UpdateSettings';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useOrg, ROLE_LABEL, ALL_PERMS, roleDefault, loginOf } from '@/lib/auth';
import { db, http } from '@/lib/api';
import { useAction, useList, byId } from '@/lib/hooks';
import { dmy, hm, dmyhm, initials, isoDate, money } from '@/lib/format';
import { useQueryParam, useTitle } from '@/lib/router';
import type { Brand, Branch, CalcCard, CatIcon, WorkMatGroup, Member, PatientStatus, Perm, PriceCategory, PriceItem, Product, Role, Room } from '@/lib/types';
import { Badge, Button, Card, Confirm, Empty, Field, Input, Modal, PageLoader, Select, Switch, Toggle, cx } from '@/components/ui';

type Tab = 'profile' | 'clinic' | 'staff' | 'schedule' | 'price' | 'works' | 'salary' | 'statuses' | 'recall' | 'agent' | 'dicts' | 'update';

export function Settings() {
  useTitle('Sozlamalar');
  const { can, me } = useOrg();
  const tabs: { key: Tab; label: string; icon: (p: { size?: number }) => React.ReactNode; show: boolean }[] = [
    { key: 'profile', label: 'Mening profilim', icon: User, show: true },
    { key: 'clinic', label: 'Klinika', icon: Building2, show: can('settings.edit') },
    { key: 'staff', label: 'Xodimlar va ruxsatlar', icon: Users, show: can('staff.manage') },
    { key: 'schedule', label: 'Jadval', icon: CalendarDays, show: can('settings.edit') || can('schedule.edit') },
    { key: 'price', label: 'Prays', icon: ListOrdered, show: can('settings.edit') },
    { key: 'works', label: 'Bajarilgan ish', icon: ToothIcon, show: can('settings.edit') || can('warehouse.admin') },
    { key: 'salary', label: 'Maosh', icon: Banknote, show: can('settings.edit') },
    { key: 'statuses', label: 'Bemor statuslari', icon: Tag, show: can('settings.edit') },
    { key: 'recall', label: 'Bemor chaqirish', icon: BellRing, show: can('settings.edit') },
    { key: 'agent', label: 'Rasm agenti', icon: Camera, show: can('settings.edit') },
    { key: 'dicts', label: 'Ma’lumotnomalar', icon: BookOpen, show: can('settings.edit') || can('cashbox.edit') },
    { key: 'update', label: 'Dasturni yangilash', icon: Download, show: me?.role === 'owner' },
  ];
  const [tab0, setTab] = useQueryParam<Tab>('tab', 'profile');
  const tab: Tab = (tab0 as string) === 'branches' ? 'clinic' : tab0;
  const cur = tabs.find((t) => t.key === tab && t.show) ? tab : 'profile';

  return (
    <div className="flex flex-col gap-4 p-6">
      <h1 className="m-0 text-3xl font-semibold tracking-[-0.02em]">Sozlamalar</h1>
      <div role="tablist" className="flex flex-wrap items-center gap-1 self-start rounded-[10px] bg-muted p-1">
        {tabs.filter((t) => t.show).map((t) => (
          <button key={t.key} role="tab" aria-selected={cur === t.key} type="button" onClick={() => setTab(t.key)}
            className={cx('inline-flex h-[30px] items-center gap-2 rounded-lg px-3 text-[15px] whitespace-nowrap', cur === t.key ? 'bg-white font-medium text-fg shadow-[0_1px_3px_rgba(7,18,30,.12)]' : 'text-sub hover:text-fg')}>
            <t.icon size={16} /> {t.label}
          </button>
        ))}
      </div>
      {cur === 'profile' && <Profile />}
      {cur === 'clinic' && <Clinic />}
      {cur === 'staff' && <Staff />}
      {cur === 'schedule' && <ScheduleTab />}
      {cur === 'price' && <Price />}
      {cur === 'works' && <Works />}
      {cur === 'salary' && <Salary />}
      {cur === 'statuses' && <Statuses />}
      {cur === 'recall' && <RecallSettings />}
      {cur === 'agent' && <AgentSettings />}
      {cur === 'dicts' && <Dicts />}
      {cur === 'update' && <UpdateSettings />}
    </div>
  );
}

/** Maketdagi sozlamalar kartasi: sarlavha va qatorlar (chapda nom va izoh, o'ngda boshqaruv). */
function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="max-w-[980px] rounded-card border border-line bg-white px-5 pt-3 pb-2">
      <h2 className="m-0 border-b border-line pb-2 text-base font-semibold">{title}</h2>
      <div className="flex flex-col">{children}</div>
    </section>
  );
}
function Item({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line py-2.5 last:border-b-0">
      <div className="flex min-w-[200px] flex-col"><span className="text-[15px]">{label}</span>{hint && <span className="text-xs text-sub">{hint}</span>}</div>
      <div className="flex w-full max-w-[220px] justify-end sm:w-auto">{children}</div>
    </div>
  );
}
const SIN = 'h-8 w-[220px] max-w-full rounded-lg border border-line bg-white px-2.5 text-[15px]';

/** Sozlamalar menyusi uchun tish belgisi (lucide'da yo'q). */
export function ToothIcon({ size = 16 }: { size?: number }) { return <CatIconSvg icon="tooth" size={size} />; }

// ---------------- Profil ----------------
function Profile() {
  const { user, me, refresh } = useOrg();
  const qc = useQueryClient();
  const [name, setName] = useState(user?.full_name ?? '');
  const [pw, setPw] = useState({ current: '', next: '', again: '' });
  const save = useAction(() => http.patch('/api/me', { full_name: name }), { success: 'Saqlandi', onDone: () => { void refresh(); } });
  const savePw = useAction(() => {
    if (pw.next !== pw.again) throw new Error('Yangi parollar mos emas');
    return http.post('/api/auth/password', { current: pw.current, next: pw.next });
  }, { success: 'Parol o‘zgartirildi', onDone: () => setPw({ current: '', next: '', again: '' }) });
  const logoutAll = useAction(() => http.post('/api/auth/logout-all'), { onDone: () => { qc.clear(); void refresh(); } });
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-0.5"><h2 className="m-0 text-lg font-semibold">Mening profilim</h2><span className="text-[13px] text-sub">Faqat sizga tegishli sozlamalar. Har bir xodim o‘zinikini o‘zgartiradi.</span></div>
      <Group title="Shaxsiy ma’lumotlar">
        <Item label="Familiya va ism"><input aria-label="Familiya va ism" className={SIN} value={name} onChange={(e) => setName(e.target.value)} onBlur={() => name.trim() && name !== user?.full_name && save.mutate(undefined)} /></Item>
        <Item label="Lavozim"><span className="text-[15px]">{ROLE_LABEL[me.role]}</span></Item>
      </Group>
      <LoginGroup />
      <MyTelegram />
      <Group title="Parol">
        {me.role !== 'owner' && <p className="m-0 border-b border-line py-2.5 text-[13px] text-sub">Parolingizni klinika rahbari ko‘ra oladi. Boshqa joyda (bank, pochta) ishlatadigan parolingizni qo‘ymang.</p>}
        <Item label="Joriy parol"><input type="password" aria-label="Joriy parol" autoComplete="current-password" className={SIN} value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} /></Item>
        <Item label="Yangi parol" hint="Kamida 8 belgi"><input type="password" aria-label="Yangi parol" autoComplete="new-password" className={SIN} value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} /></Item>
        <Item label="Yangi parolni takrorlang"><input type="password" aria-label="Yangi parolni takrorlang" autoComplete="new-password" className={SIN} value={pw.again} onChange={(e) => setPw({ ...pw, again: e.target.value })} /></Item>
        <div className="flex flex-wrap justify-end gap-2 py-2.5">
          <Button size="sm" variant="ghost" onClick={() => logoutAll.mutate(undefined)}>Barcha qurilmalardan chiqish</Button>
          <Button size="sm" variant="primary" loading={savePw.isPending} disabled={!pw.current || !pw.next} onClick={() => savePw.mutate(undefined)}>Parolni yangilash</Button>
        </div>
      </Group>
      <Group title="Qurilmalarim"><div className="py-2.5"><Devices base="/api/me/devices" /></div></Group>
    </div>
  );
}

// ---------------- Klinika ----------------
function Clinic() {
  const { org, refresh } = useOrg();
  const [orgName, setOrgName] = useState(org.name);
  const upd = useAction((patch: Record<string, unknown>) => http.patch('/api/org', patch), { success: 'Saqlandi', onDone: () => { void refresh(); } });
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-0.5"><h2 className="m-0 text-lg font-semibold">Klinika sozlamalari</h2><span className="text-[13px] text-sub">Butun klinika uchun. Faqat egasi va administratorlar o‘zgartiradi.</span></div>
      <Group title="Klinika">
        <Item label="Klinika nomi"><input aria-label="Klinika nomi" className={SIN} value={orgName} onChange={(e) => setOrgName(e.target.value)} onBlur={() => orgName.trim() && orgName !== org.name && upd.mutate({ name: orgName.trim() })} /></Item>
        <Item label="Qoldiq yetmasa ham material chiqarish" hint="Akt yopilganda omborda yetarli material bo‘lmasa, qoldiq manfiy bo‘ladi">
          <Toggle on={org.allow_negative_stock} label="Qoldiq yetmasa ham material chiqarish" onChange={(v) => upd.mutate({ allow_negative_stock: v })} />
        </Item>
      </Group>
      <PhotoArchive />
      <Branches />
    </div>
  );
}

// Rasmlar arxivi: biriktirilgan fayllar ~15 daqiqada yopiq Telegram kanalga; serverda faqat kichik nusxa qoladi.
interface ArchStatus { bot: boolean; linked: boolean; via_scan?: boolean; code: string | null; keep_days: number; last_run: string | null; pending: number; pending_bytes: number; archived: number; deleted: number; freed_bytes: number; local_bytes: number; errors: number }
const mb = (b: number) => `${(Number(b) / 1024 / 1024).toLocaleString('ru-RU', { maximumFractionDigits: 1 })} MB`;
function PhotoArchive() {
  const q = useQuery({ queryKey: ['archive', 'status'], queryFn: () => http.get<ArchStatus>('/api/archive/status') });
  const [keep, setKeep] = useState<string | null>(null);
  const link = useAction(() => http.post('/api/archive/link'), { onDone: () => { void q.refetch(); } });
  const unlink = useAction(() => http.del('/api/archive/link'), { success: 'Kanal uzildi', onDone: () => { void q.refetch(); } });
  const saveKeep = useAction(() => http.patch('/api/archive/settings', { keep_days: Math.max(0, Math.min(365, Math.round(Number(keep) || 0))) }), { success: 'Saqlandi', onDone: () => { setKeep(null); void q.refetch(); } });
  const run = useAction(() => http.post<{ sent: number; deleted: number }>('/api/archive/run'), { onDone: (r) => { toast.success(`Kanalga yuborildi: ${r.sent} ta · serverdan o‘chirildi: ${r.deleted} ta`); void q.refetch(); } });
  const s = q.data;
  if (!s) return null;
  return (
    <Group title="Rasmlar arxivi (Telegram)">
      {!s.bot ? <div className="py-3 text-sm text-sub">Telegram bot sozlanmagan — serverdagi .env faylga TELEGRAM_BOT_TOKEN qo‘shing.</div> : <>
        <Item label="Arxiv kanali" hint="Bemorga biriktirilgan rentgen va fotolar 10–25 daqiqada shu yopiq kanalga yuboriladi (#bemor_ismi bilan), serverda faqat kichik nusxasi qoladi">
          {s.linked
            ? <span className="flex items-center gap-2 text-sm"><b className="text-ok">✓ Ulangan</b><Button size="sm" onClick={() => { if (confirm('Kanal uzilsinmi? Arxivdagi rasmlar kanalda qoladi, lekin yangilari yuborilmaydi.')) unlink.mutate(undefined); }}>Uzish</Button></span>
            : <span className="flex flex-wrap items-center gap-2 text-sm">{s.via_scan && <b className="text-ok">✓ Skaner kanaliga boradi</b>}
                <Button size="sm" variant={s.via_scan ? 'outline' : 'primary'} loading={link.isPending} onClick={() => link.mutate(undefined)}>{s.via_scan ? 'Alohida kanal ulash' : 'Kanalni ulash'}</Button></span>}
        </Item>
        {!s.linked && s.code && (
          <div className="flex flex-col gap-1.5 border-t border-line py-3 text-sm">
            <b>Kanalni ulash tartibi:</b>
            <span>1. Telegramda <b>yopiq (private) kanal</b> yarating, masalan «Tish Duxtir arxiv».</span>
            <span>2. Kanal sozlamalari → Administratorlar → botingizni qo‘shing (xabar yuborish huquqi bilan).</span>
            <span>3. Kanalga quyidagi xabarni yozing: <code className="rounded bg-muted px-1.5 py-0.5 text-[13px]">/arxiv {s.code}</code></span>
            <span>4. Bot «✅ ulandi» deb javob beradi — shu sahifani yangilang.</span>
            <Button size="sm" className="self-start" onClick={() => void q.refetch()}>Yangilash</Button>
          </div>
        )}
        <Item label="Asl faylni serverda saqlash, kun" hint="0 — kanalga yuborilishi bilan serverdan o‘chiriladi. Dasturda o‘rnida «Rasm» belgisi turadi, bosilsa Telegramdan ochiladi">
          <span className="flex items-center gap-2">
            <input type="number" min={0} max={365} aria-label="Saqlash kunlari" className={cx(SIN, '!w-20 text-right')} value={keep ?? String(s.keep_days)} onChange={(e) => setKeep(e.target.value)} />
            {keep !== null && keep !== String(s.keep_days) && <Button size="sm" variant="primary" loading={saveKeep.isPending} onClick={() => saveKeep.mutate(undefined)}>Saqlash</Button>}
          </span>
        </Item>
        <div className="grid grid-cols-2 gap-x-6 gap-y-1 border-t border-line py-3 text-sm sm:grid-cols-4">
          <span className="text-sub">Yuborilishi kutilmoqda</span><b>{s.pending} ta · {mb(s.pending_bytes)}</b>
          <span className="text-sub">Kanalda</span><b>{s.archived} ta</b>
          <span className="text-sub">Serverda band</span><b>{mb(s.local_bytes)}</b>
          <span className="text-sub">Bo‘shatilgan joy</span><b className="text-ok">{mb(s.freed_bytes)}</b>
          <span className="text-sub">Oxirgi yuborish</span><b>{s.last_run ? dmy(s.last_run) : '—'}</b>
          {s.errors > 0 && <><span className="text-sub">Yuborilmagan (xato)</span><b className="text-bad">{s.errors} ta</b></>}
        </div>
        {(s.linked || s.via_scan) && <div className="border-t border-line py-3"><Button size="sm" loading={run.isPending} onClick={() => run.mutate(undefined)}>Hozir yuborish</Button> <span className="ml-2 text-xs text-sub">kutib turmasdan hozir yuboriladi</span></div>}
      </>}
    </Group>
  );
}

// ---------------- Jadval ----------------
interface Res { id: string; branch_id: string; room_id: string | null; starts_at: string; ends_at: string; reason: string }
interface Shift { id: string; member_id: string; room_id: string | null; shift_date: string; starts_at: string; ends_at: string }
function ScheduleTab() {
  const { branch, can, refresh, members } = useOrg();
  const rooms = useList<Room>('rooms', { branch_id: branch.id, is_active: true });
  const t0 = isoDate(new Date());
  const res = useList<Res>('time_reservations', { branch_id: branch.id, 'starts_at.gte': new Date(t0 + 'T00:00:00').toISOString() }, { limit: 50 });
  const shifts = useList<Shift>('staff_shifts', { branch_id: branch.id, 'shift_date.gte': t0 }, { limit: 100 });
  const [b, setB] = useState({ slot_minutes: branch.slot_minutes, days_visible: branch.days_visible, work_start: branch.work_start.slice(0, 5), work_end: branch.work_end.slice(0, 5) });
  const [r, setR] = useState({ date: t0, from: '13:00', to: '14:00', reason: 'Tushlik', room_id: '' });
  const [sh, setSh] = useState({ member_id: '', date: t0, from: branch.work_start.slice(0, 5), to: branch.work_end.slice(0, 5), room_id: '' });
  const staff = members.filter((m) => m.is_active && m.role !== 'doctor');
  const mm = byId(members), rm = byId(rooms.data);
  const saveBranch = useAction(() => db.update('branches', branch.id, b), { success: 'Saqlandi', onDone: () => { void refresh(); } });
  const at = (d: string, t: string) => new Date(`${d}T${t}:00`).toISOString();
  const addRes = useAction(() => db.insert('time_reservations', { branch_id: branch.id, room_id: r.room_id || null, starts_at: at(r.date, r.from), ends_at: at(r.date, r.to), reason: r.reason }), { invalidate: ['time_reservations'], success: 'Vaqt band qilindi' });
  const delRes = useAction((id: string) => db.remove('time_reservations', id), { invalidate: ['time_reservations'] });
  const addShift = useAction(() => db.insert('staff_shifts', { branch_id: branch.id, member_id: sh.member_id, room_id: sh.room_id || null, shift_date: sh.date, starts_at: sh.from, ends_at: sh.to }), { invalidate: ['staff_shifts'], success: 'Smena qo‘shildi' });
  const delShift = useAction((id: string) => db.remove('staff_shifts', id), { invalidate: ['staff_shifts'] });
  const IN = 'h-8 rounded-lg border border-line bg-white px-2 text-sm';
  return (
    <div className="flex flex-col gap-4">
      {can('settings.edit') && (
        <Group title={`Jadval ko‘rinishi · ${branch.name}`}>
          <Item label="Ish kuni boshlanishi"><input type="time" aria-label="Ish kuni boshlanishi" className={SIN} value={b.work_start} onChange={(e) => setB({ ...b, work_start: e.target.value })} /></Item>
          <Item label="Ish kuni tugashi"><input type="time" aria-label="Ish kuni tugashi" className={SIN} value={b.work_end} onChange={(e) => setB({ ...b, work_end: e.target.value })} /></Item>
          <Item label="Qabul qadami" hint="Jadvalni bosganda yangi qabul shu qadamga yaxlitlanadi">
            <select aria-label="Qabul qadami" className={SIN} value={b.slot_minutes} onChange={(e) => setB({ ...b, slot_minutes: Number(e.target.value) })}>{[10, 15, 20, 30, 60].map((m) => <option key={m} value={m}>{m} daqiqa</option>)}</select>
          </Item>
          <Item label="Ko‘rsatiladigan kunlar soni" hint="Har bir xodim jadval sozlamalarida o‘zi uchun o‘zgartira oladi">
            <select aria-label="Kunlar soni" className={SIN} value={b.days_visible} onChange={(e) => setB({ ...b, days_visible: Number(e.target.value) })}>{[1, 2, 3, 4, 5, 6, 7].map((m) => <option key={m} value={m}>{m}</option>)}</select>
          </Item>
          <div className="flex justify-end py-2.5"><Button size="sm" variant="primary" loading={saveBranch.isPending} onClick={() => saveBranch.mutate(undefined)}>Saqlash</Button></div>
        </Group>
      )}
      {can('schedule.edit', branch.id) && <>
        <Group title="Vaqtni band qilish (tushlik, yig‘ilish, ta’mir)">
          <div className="flex flex-wrap items-center gap-2 py-2.5">
            <input type="date" aria-label="Sana" className={IN} value={r.date} onChange={(e) => setR({ ...r, date: e.target.value })} />
            <input type="time" aria-label="Dan" className={IN} value={r.from} onChange={(e) => setR({ ...r, from: e.target.value })} />
            <input type="time" aria-label="Gacha" className={IN} value={r.to} onChange={(e) => setR({ ...r, to: e.target.value })} />
            <input aria-label="Sabab" className={cx(IN, 'w-40')} value={r.reason} onChange={(e) => setR({ ...r, reason: e.target.value })} />
            <select aria-label="Kabinet" className={IN} value={r.room_id} onChange={(e) => setR({ ...r, room_id: e.target.value })}><option value="">Barcha kabinetlar</option>{(rooms.data ?? []).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
            <Button size="sm" disabled={!r.reason.trim()} loading={addRes.isPending} onClick={() => addRes.mutate(undefined)}>Band qilish</Button>
          </div>
          {(res.data ?? []).map((x) => (
            <div key={x.id} className="flex items-center gap-3 border-t border-line py-2 text-sm">
              <span className="w-28 text-sub">{dmy(x.starts_at)}</span><span className="w-28">{hm(x.starts_at)} – {hm(x.ends_at)}</span>
              <span className="flex-1">{x.reason}{x.room_id && <span className="text-sub"> · {rm.get(x.room_id)?.name}</span>}</span>
              <button type="button" aria-label="O‘chirish" onClick={() => delRes.mutate(x.id)} className="text-faint hover:text-bad"><Trash2 size={14} /></button>
            </div>
          ))}
        </Group>
        <Group title="Ish va dam olish kunlari (xodimlar smenasi)">
          <div className="flex flex-wrap items-center gap-2 py-2.5">
            <select aria-label="Xodim" className={IN} value={sh.member_id} onChange={(e) => setSh({ ...sh, member_id: e.target.value })}><option value="">Xodimni tanlang</option>{staff.map((m) => <option key={m.id} value={m.id}>{m.full_name}</option>)}</select>
            <input type="date" aria-label="Sana" className={IN} value={sh.date} onChange={(e) => setSh({ ...sh, date: e.target.value })} />
            <input type="time" aria-label="Dan" className={IN} value={sh.from} onChange={(e) => setSh({ ...sh, from: e.target.value })} />
            <input type="time" aria-label="Gacha" className={IN} value={sh.to} onChange={(e) => setSh({ ...sh, to: e.target.value })} />
            <select aria-label="Kabinet" className={IN} value={sh.room_id} onChange={(e) => setSh({ ...sh, room_id: e.target.value })}><option value="">—</option>{(rooms.data ?? []).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
            <Button size="sm" disabled={!sh.member_id} loading={addShift.isPending} onClick={() => addShift.mutate(undefined)}>Smena qo‘shish</Button>
          </div>
          {(shifts.data ?? []).map((x) => (
            <div key={x.id} className="flex items-center gap-3 border-t border-line py-2 text-sm">
              <span className="w-28 text-sub">{dmy(x.shift_date)}</span><span className="w-28">{x.starts_at.slice(0, 5)} – {x.ends_at.slice(0, 5)}</span>
              <span className="flex-1">{mm.get(x.member_id)?.full_name}{x.room_id && <span className="text-sub"> · {rm.get(x.room_id)?.name}</span>}</span>
              <button type="button" aria-label="O‘chirish" onClick={() => delShift.mutate(x.id)} className="text-faint hover:text-bad"><Trash2 size={14} /></button>
            </div>
          ))}
          <p className="m-0 py-2 text-xs text-sub">Smenalar jadvalning «Assistentlar» va «Administratorlar» ko‘rinishida chiqadi (jadval sozlamalari → Jadval turi).</p>
        </Group>
      </>}
    </div>
  );
}

// ---------------- Maosh ----------------
interface PayStaff { id: string; user_id: string; full_name: string; role: Member['role']; color: string; daily_rate: number; lunch: number; is_active: boolean; photo_since: string | null; photo_hold_since: string | null; bot: boolean }
interface PaySettings { doctor_share_percent: number; clinic_fund_percent: number; nurse_lunch: number; staff: PayStaff[] }
function Salary() {
  const { refresh } = useOrg();
  const q = useQuery({ queryKey: ['payroll', 'settings'], queryFn: () => http.get<PaySettings>('/api/payroll/settings') });
  if (!q.data) return <PageLoader />;
  return <SalaryForm s={q.data} onSaved={() => { void q.refetch(); void refresh(); }} />;
}
function SalaryForm({ s, onSaved }: { s: PaySettings; onSaved: () => void }) {
  const [pct, setPct] = useState(String(s.doctor_share_percent ?? 30));
  const [fund, setFund] = useState(String(s.clinic_fund_percent ?? 20));
  const [rates, setRates] = useState<Record<string, string>>(() => Object.fromEntries(s.staff.map((x) => [x.id, x.daily_rate ? String(x.daily_rate) : ''])));
  const [lunches, setLunches] = useState<Record<string, string>>(() => Object.fromEntries(s.staff.map((x) => [x.id, x.lunch ? String(x.lunch) : ''])));
  const [photo, setPhoto] = useState<Record<string, { since: string | null; hold: string | null }>>(() => Object.fromEntries(s.staff.map((x) => [x.id, { since: x.photo_since, hold: x.photo_hold_since }])));
  const setP = (id: string, v: { since: string | null; hold: string | null }) => setPhoto((o) => ({ ...o, [id]: v }));
  const docs = s.staff.filter((x) => x.is_active && (x.role === 'doctor' || x.photo_since));
  const [all, setAll] = useState(false);
  const n = (v: string, max?: number) => { const x = Math.max(0, Number(v) || 0); return max ? Math.min(max, x) : Math.round(x); };
  const save = useAction(async () => {
    await http.patch('/api/org', { doctor_share_percent: n(pct, 100) });
    await http.patch('/api/payroll/settings', { clinic_fund_percent: n(fund, 100),
      rates: s.staff.map((x) => ({ member_id: x.id, daily_rate: n(rates[x.id] ?? ''), lunch: n(lunches[x.id] ?? '') })),
      photos: s.staff.filter((x) => photo[x.id]!.since !== x.photo_since || photo[x.id]!.hold !== x.photo_hold_since).map((x) => ({ member_id: x.id, ...photo[x.id]! })) });
  }, { success: 'Saqlandi', onDone: onSaved });
  const staff = s.staff.filter((x) => x.is_active && (all || x.role === 'assistant' || x.daily_rate > 0 || x.lunch > 0));
  return (
    <div className="flex max-w-[860px] flex-col gap-4">
      <Group title="Pul taqsimoti">
        <Item label="Umumiy shifokor ulushi, %" hint="Praysda alohida ulush yozilmagan ishlar va ishga to‘g‘ri kelmagan to‘lovlar uchun. Har bir ishga alohida: Sozlamalar → Prays">
          <input type="number" min={0} max={100} aria-label="Umumiy shifokor ulushi" className={cx(SIN, '!w-24 text-right')} value={pct} onChange={(e) => setPct(e.target.value)} />
        </Item>
        <Item label="Klinika fondi, %" hint="Kassaga tushgan umumiy summadan — kommunal, soliq va boshqa xarajatlar uchun">
          <input type="number" min={0} max={100} aria-label="Klinika fondi" className={cx(SIN, '!w-24 text-right')} value={fund} onChange={(e) => setFund(e.target.value)} />
        </Item>
      </Group>
      <Group title="Shifokorlar: rasm va oylik">
        <div className="flex flex-col py-2">
          <span className="pb-2 text-sm text-sub"><b>Eslatma</b> — rasm yuklanmagan ish summasi shifokorning o‘ziga ko‘rinmay turadi, bot 19:00 va 09:00 da yozadi. Oylik esa kassada avvalgidek hisoblanadi.<br />
            <b>To‘xtatish</b> — rasmsiz ish summasi kassadagi qarzga ham qo‘shilmaydi, rasm yuklansa o‘zi qo‘shiladi.<br />Ikkalasi ham o‘chiq bo‘lsa, oylik rasmsiz hisoblanadi. Tanlangan sanadan oldingi ishlarga tegmaydi.</span>
          {docs.map((x) => {
            const v = photo[x.id]!, today = isoDate(new Date());
            return (
              <div key={x.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-line py-2.5 text-sm">
                <span className="h-2.5 w-2.5 flex-none rounded-full" style={{ background: x.color }} />
                <span className="min-w-[180px] flex-1">{x.full_name}{v.since && !x.bot && <span className="block text-xs text-bad">Telegram botga ulanmagan — xabar bormaydi</span>}</span>
                <PhotoSwitch label="Eslatma" name={x.full_name} value={v.since} onChange={(d) => setP(x.id, { since: d, hold: d ? (v.hold && v.hold < d ? d : v.hold) : null })} today={today} />
                <PhotoSwitch label="To‘xtatish" name={x.full_name} value={v.hold} onChange={(d) => setP(x.id, { since: d && (!v.since || v.since > d) ? d : v.since, hold: d })} today={today} />
              </div>
            );
          })}
          {docs.length === 0 && <span className="py-2 text-sm text-sub">Shifokor yo‘q.</span>}
        </div>
      </Group>
      <Group title="Hamshiralar: kunlik summa va obed">
        <div className="flex flex-col py-2">
          <span className="pb-2 text-sm text-sub">Kassa → «ishlaganlar»: kelganini belgilab «Tasdiqlash» bosilsa — kunlik + obed kassadan darhol xarajat bo‘ladi.</span>
          <div className="flex items-center gap-3 pb-1 text-xs text-sub"><span className="flex-1" /><span className="w-36 text-right">Kunlik</span><span className="w-36 text-right">Obed</span><span className="w-10" /></div>
          {staff.map((x) => (
            <label key={x.id} className="flex items-center gap-3 border-t border-line py-2 text-sm">
              <span className="h-2.5 w-2.5 flex-none rounded-full" style={{ background: x.color }} />
              <span className="flex-1">{x.full_name} <span className="text-xs text-sub">· {ROLE_LABEL[x.role]}</span></span>
              <input type="number" min={0} placeholder="0" aria-label={`${x.full_name}: kunlik summa`} className={cx(SIN, '!w-36 text-right')}
                value={rates[x.id] ?? ''} onChange={(e) => setRates({ ...rates, [x.id]: e.target.value })} />
              <input type="number" min={0} placeholder="0" aria-label={`${x.full_name}: obed`} className={cx(SIN, '!w-36 text-right')}
                value={lunches[x.id] ?? ''} onChange={(e) => setLunches({ ...lunches, [x.id]: e.target.value })} />
              <span className="w-10 text-sub">so‘m</span>
            </label>
          ))}
          {staff.length === 0 && <span className="py-2 text-sm text-sub">Assistent (hamshira) yo‘q.</span>}
          <label className="flex items-center gap-1.5 border-t border-line pt-2 text-xs text-sub"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> Boshqa xodimlarni ham ko‘rsatish</label>
        </div>
      </Group>
      <Button variant="primary" className="self-start" loading={save.isPending} onClick={() => save.mutate(undefined)}>Saqlash</Button>
    </div>
  );
}

/** Tugma va «qaysi kundan» sanasi. */
function PhotoSwitch({ label, name, value, onChange, today }: { label: string; name: string; value: string | null; onChange: (d: string | null) => void; today: string }) {
  return (
    <span className="flex w-[228px] items-center gap-1.5">
      <button type="button" role="switch" aria-checked={!!value} aria-label={`${name}: ${label}`} onClick={() => onChange(value ? null : today)}
        className={cx('relative h-6 w-11 flex-none rounded-full transition-colors', value ? 'bg-primary' : 'bg-[#cbd5e1]')}>
        <span className={cx('absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all', value ? 'left-[22px]' : 'left-0.5')} /></button>
      <span className="w-[62px]">{label}</span>
      {value && <input type="date" aria-label={`${name}: ${label} qaysi kundan`} title="Qaysi kundan" value={value} onChange={(e) => e.target.value && onChange(e.target.value)} className="h-8 w-[118px] rounded-lg border border-line bg-white px-1.5 text-xs" />}
    </span>
  );
}

// ---------------- Bajarilgan ish: kategoriya → ish → kerakli materiallar ----------------
function Works() {
  const cats = useList<PriceCategory>('price_categories');
  const items = useList<PriceItem>('price_items', { archived: false });
  const cards = useList<CalcCard>('calc_cards');
  const products = useList<Product>('products', { archived: false });
  const brands = useList<Brand>('brands');
  const groups = useList<WorkMatGroup>('work_mat_groups');
  const [renCat, setRenCat] = useState<{ id: string; name: string } | null>(null);
  const renameCat = useAction(({ id, name }: { id: string; name: string }) => db.update('price_categories', id, { name }), { invalidate: ['price_categories'], onDone: () => setRenCat(null) });
  const setTeeth = useAction(({ id, on }: { id: string; on: boolean }) => db.update('price_categories', id, { ask_teeth: on }), { invalidate: ['price_categories'] });
  const [catId, setCatId] = useState<string | null>(null);
  const [workId, setWorkId] = useState<string | null>(null);
  const [nc, setNc] = useState('');
  const [nw, setNw] = useState('');
  const cat = cats.data?.find((c) => c.id === catId) ?? cats.data?.[0];
  const works = (items.data ?? []).filter((i) => i.category_id === cat?.id);
  const work = works.find((w) => w.id === workId) ?? works[0];
  const addCat = useAction(() => db.insert<PriceCategory>('price_categories', { name: nc.trim(), position: cats.data?.length ?? 0, color_idx: (cats.data?.length ?? 0) % 6 }),
    { invalidate: ['price_categories'], onDone: (c) => { setNc(''); setCatId(c.id); setWorkId(null); } });
  const setIcon = useAction(({ id, icon }: { id: string; icon: CatIcon }) => db.update('price_categories', id, { icon }), { invalidate: ['price_categories'] });
  const delCat = useAction((id: string) => db.remove('price_categories', id), { invalidate: ['price_categories', 'price_items'], onDone: () => setCatId(null) });
  const addWork = useAction(() => db.insert<PriceItem>('price_items', { category_id: cat!.id, name: nw.trim(), price: 0, position: works.length }),
    { invalidate: ['price_items'], onDone: (w) => { setNw(''); setWorkId(w.id); } });
  const delWork = useAction((id: string) => db.update('price_items', id, { archived: true }), { invalidate: ['price_items'] });
  const [askDel, setAskDel] = useState<{ kind: 'cat' | 'work'; id: string; name: string } | null>(null);
  const row = (on: boolean) => cx('flex items-center gap-3 rounded-lg md:gap-1', on ? 'bg-[#e6f6fc] font-semibold text-primary-hover' : 'text-fg');
  const H = 'px-1.5 pb-1.5 text-xs font-semibold tracking-[.04em] text-sub uppercase';
  const IN = 'h-9 min-w-0 flex-1 rounded-md border border-line px-2.5 text-sm';
  const PLUS = 'h-9 w-9 flex-none rounded-md bg-primary text-xl text-white disabled:opacity-50';
  return (
    <div className="flex max-w-[1380px] flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h2 className="m-0 text-lg font-semibold">Bajarilgan ish</h2>
        <span className="text-sm text-sub">Kategoriya va ishlarni kiriting, har bir ishga ombordagi kerakli materiallar va odatdagi miqdorini biriktiring. Shifokor «Material xarajat»ni ochganda shu ro‘yxat chiqadi. Ishlar Praysdagi xizmatlar bilan bir xil — narxi Prays bo‘limida.</span>
      </div>
      <div className="flex flex-wrap overflow-hidden rounded-2xl border border-line bg-white shadow-[0_1px_2px_rgba(7,18,30,.04)]">
        <section aria-label="Kategoriyalar" className="flex flex-[1_1_220px] flex-col gap-1 border-r border-line p-3.5">
          <span className={H}>Kategoriyalar</span>
          {(cats.data ?? []).map((c) => (
            <div key={c.id} className={row(c.id === cat?.id)}>
              {renCat?.id === c.id ? (
                <form className="flex flex-1 gap-1 p-1" onSubmit={(e) => { e.preventDefault(); if (renCat.name.trim()) renameCat.mutate({ id: c.id, name: renCat.name.trim() }); }}>
                  <input autoFocus aria-label="Kategoriya nomi" value={renCat.name} onChange={(e) => setRenCat({ id: c.id, name: e.target.value })}
                    onKeyDown={(e) => { if (e.key === 'Escape') setRenCat(null); }} className="h-8 min-w-0 flex-1 rounded-md border border-primary px-2 text-sm font-normal text-fg" />
                  <button type="submit" className="h-8 rounded-md bg-primary px-2 text-xs text-white">OK</button>
                </form>
              ) : (
                <button type="button" onClick={() => { setCatId(c.id); setWorkId(null); }} className="flex min-h-10 flex-1 items-center gap-2 px-2.5 text-left text-sm">
                  <CatIconSvg icon={c.icon} size={16} />{c.name} <span className="text-xs font-normal text-sub">· {(items.data ?? []).filter((i) => i.category_id === c.id).length}</span>
                </button>
              )}
              {renCat?.id !== c.id && <button type="button" onClick={() => setRenCat({ id: c.id, name: c.name })} aria-label={`${c.name}: nomini tahrirlash`} title="Nomini tahrirlash" className="grid h-10 w-10 flex-none place-items-center rounded-md text-faint hover:text-primary md:h-8 md:w-8"><Pencil size={14} /></button>}
              <button type="button" onClick={() => setAskDel({ kind: 'cat', id: c.id, name: c.name })} aria-label="Kategoriyani o‘chirish" title="O‘chirish" className="grid h-10 w-10 flex-none place-items-center rounded-md text-faint hover:text-bad md:h-8 md:w-8"><Trash2 size={15} /></button>
            </div>
          ))}
          <form className="mt-1.5 flex gap-1.5" onSubmit={(e) => { e.preventDefault(); if (nc.trim()) addCat.mutate(undefined); }}>
            <label htmlFor="wsNc" className="sr-only">Yangi kategoriya</label>
            <input id="wsNc" placeholder="Yangi kategoriya" value={nc} onChange={(e) => setNc(e.target.value)} className={IN} />
            <button type="submit" aria-label="Kategoriya qo‘shish" disabled={!nc.trim()} className={PLUS}>+</button>
          </form>
          {cat && (
            <label className="mt-3 flex items-start gap-2.5 rounded-lg bg-surface p-2.5 text-sm">
              <Toggle on={cat.ask_teeth} label="Tish formulasi so‘ralsin" onChange={(v) => setTeeth.mutate({ id: cat.id, on: v })} />
              <span><b className="font-medium">Tish formulasi</b><br /><span className="text-xs text-sub">«{cat.name}» tanlanganda shifokordan tishlar so‘ralsin</span></span>
            </label>
          )}
          {cat && (
            <div className="mt-2 flex flex-wrap gap-1" role="radiogroup" aria-label="Kategoriya belgisi">
              {CAT_ICONS.map((i) => (
                <button key={i.key} type="button" role="radio" aria-checked={cat.icon === i.key} title={i.label} onClick={() => setIcon.mutate({ id: cat.id, icon: i.key })}
                  className={cx('grid h-8 w-8 place-items-center rounded-md', cat.icon === i.key ? 'bg-primary text-white' : 'bg-muted text-sub')}><CatIconSvg icon={i.key} size={16} /></button>
              ))}
            </div>
          )}
        </section>
        <section aria-label="Ishlar" className="flex flex-[1_1_280px] flex-col gap-1 border-r border-line p-3.5">
          <span className={H}>{cat?.name ?? ''} — ishlar</span>
          {works.map((w) => (
            <div key={w.id} className={row(w.id === work?.id)}>
              <button type="button" onClick={() => setWorkId(w.id)} className="flex min-h-11 flex-1 flex-col justify-center px-2.5 py-1 text-left">
                <span className="text-sm">{w.name || 'Nomsiz'}</span>
                <span className="text-xs font-normal text-sub">{(cards.data ?? []).filter((c) => c.price_item_id === w.id).length} ta material</span>
              </button>
              <button type="button" onClick={() => setAskDel({ kind: 'work', id: w.id, name: w.name })} aria-label="Ishni o‘chirish" title="O‘chirish" className="grid h-10 w-10 flex-none place-items-center rounded-md text-faint hover:text-bad md:h-8 md:w-8"><Trash2 size={15} /></button>
            </div>
          ))}
          {cat && (
            <form className="mt-1.5 flex gap-1.5" onSubmit={(e) => { e.preventDefault(); if (nw.trim()) addWork.mutate(undefined); }}>
              <label htmlFor="wsNw" className="sr-only">Yangi ish</label>
              <input id="wsNw" placeholder="Yangi ish nomi" value={nw} onChange={(e) => setNw(e.target.value)} className={IN} />
              <button type="submit" aria-label="Ish qo‘shish" disabled={!nw.trim()} className={PLUS}>+</button>
            </form>
          )}
        </section>
        <section aria-label="Materiallar" className="flex flex-[2_1_420px] flex-col gap-2 px-[18px] py-3.5">
          <span className="text-xs font-semibold tracking-[.04em] text-sub uppercase">{work?.name ?? 'Ish'} — materiallar</span>
          {!work ? <span className="py-6 text-sm text-sub">Avval ish qo‘shing yoki tanlang.</span>
            : <WorkMaterials work={work} allWorks={items.data ?? []} products={products.data ?? []} brands={brands.data ?? []} cards={cards.data ?? []} groups={groups.data ?? []} />}
        </section>
        <Confirm open={!!askDel} danger yes="O‘chirish" loading={delCat.isPending || delWork.isPending} onNo={() => setAskDel(null)}
          onYes={() => { if (!askDel) return; if (askDel.kind === 'cat') delCat.mutate(askDel.id); else delWork.mutate(askDel.id); setAskDel(null); }}
          text={askDel?.kind === 'cat' ? `«${askDel.name}» kategoriyasi o‘chirilsinmi? Undagi barcha ishlar va ularning materiallari ham butunlay o‘chadi — buni qaytarib bo‘lmaydi.` : `«${askDel?.name ?? ''}» ishi o‘chirilsinmi? U praysdan ham arxivga o‘tadi.`} />
      </div>
    </div>
  );
}

// ---------------- Ma'lumotnomalar ----------------
interface Tpl { id: string; name: string; stages: unknown[] }
function Dicts() {
  const tpls = useList<Tpl>('plan_templates');
  const del = useAction((id: string) => db.remove('plan_templates', id), { invalidate: ['plan_templates'], success: 'Shablon o‘chirildi' });
  const cats = useList<{ id: string; name: string; archived: boolean }>('expense_categories');
  return (
    <div className="grid max-w-[980px] gap-4 md:grid-cols-2">
      <Group title="Davolash rejasi shablonlari">
        {(tpls.data ?? []).map((t) => (
          <div key={t.id} className="flex items-center gap-3 border-b border-line py-2 text-sm last:border-b-0">
            <span className="flex-1">{t.name}</span><span className="text-sub">{t.stages.length} bosqich</span>
            <button type="button" aria-label="O‘chirish" onClick={() => del.mutate(t.id)} className="text-faint hover:text-bad"><Trash2 size={14} /></button>
          </div>
        ))}
        {tpls.data?.length === 0 && <div className="py-4 text-sm text-sub">Shablon yo‘q. Bemor kartasida reja sozlamalari → «Shablon sifatida saqlash».</div>}
      </Group>
      <Group title="Xarajat kategoriyalari">
        {(cats.data ?? []).filter((c) => !c.archived).map((c) => <div key={c.id} className="border-b border-line py-2 text-sm last:border-b-0">{c.name}</div>)}
        <div className="py-2 text-xs text-sub">Tahrirlash: Kassa → sozlamalar (⚙).</div>
      </Group>
    </div>
  );
}

// ---------------- Xodimlar ----------------
const ROLE_TABS: { key: Role | ''; label: string }[] = [
  { key: '', label: 'Hammasi' }, { key: 'doctor', label: 'Shifokorlar' }, { key: 'assistant', label: 'Assistentlar' },
  { key: 'admin', label: 'Administratorlar' }, { key: 'curator', label: 'Kuratorlar' }, { key: 'storekeeper', label: 'Omborchilar' },
];
const COLORS = ['#0ea5e9', '#8b5cf6', '#f97316', '#10b981', '#ef4444', '#eab308', '#ec4899', '#14b8a6', '#6366f1', '#64748b'];

/** Shu akkauntning logini va uni almashtirish (joriy parol bilan). */
function LoginGroup() {
  const { user, refresh } = useOrg();
  const [f, setF] = useState<{ login: string; current: string } | null>(null);
  const save = useAction(() => http.post('/api/auth/login-change', f!), { success: 'Login o‘zgartirildi. Keyingi safar yangi login bilan kiring', onDone: () => { setF(null); void refresh(); } });
  return (
    <Group title="Login">
      <Item label="Siz shu login bilan kirgansiz" hint="Email yoki telefon raqami">
        <span className="flex flex-wrap items-center justify-end gap-2"><b className="font-medium break-all">{loginOf(user)}</b>
          {!f && <Button size="sm" onClick={() => setF({ login: '', current: '' })}><Pencil size={13} /> O‘zgartirish</Button>}</span>
      </Item>
      {f && <form onSubmit={(e) => { e.preventDefault(); save.mutate(undefined); }}>
        <Item label="Yangi login" hint="Eski login ishlamay qoladi"><input aria-label="Yangi login" autoFocus autoComplete="off" placeholder="+998 90 123 45 67 yoki email" className={SIN} value={f.login} onChange={(e) => setF({ ...f, login: e.target.value })} /></Item>
        <Item label="Joriy parol" hint="O‘zingiz ekaningizni tasdiqlash uchun"><input type="password" aria-label="Loginni tasdiqlash uchun joriy parol" autoComplete="current-password" className={SIN} value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} /></Item>
        <div className="flex justify-end gap-2 py-2.5">
          <Button size="sm" variant="ghost" onClick={() => setF(null)}>Bekor qilish</Button>
          <Button size="sm" variant="primary" type="submit" loading={save.isPending} disabled={f.login.trim().length < 3 || !f.current}>Loginni saqlash</Button>
        </div>
      </form>}
    </Group>
  );
}

/** O'z Telegramini ulash / uzish. */
function MyTelegram() {
  const q = useQuery({ queryKey: ['me-telegram'], queryFn: () => http.get<{ enabled: boolean; linked: boolean; name: string | null; reports: boolean }>('/api/me/telegram') });
  const [url, setUrl] = useState<string | null>(null);
  const [ask, setAsk] = useState(false);
  const gen = useAction(() => http.post<{ url: string }>('/api/me/telegram'), { onDone: (r) => setUrl(r.url) });
  const unlink = useAction(() => http.del('/api/me/telegram'), { success: 'Telegram uzildi', onDone: () => { setAsk(false); void q.refetch(); } });
  const t = q.data;
  if (!t) return null;
  return (
    <Group title="Telegram">
      <Item label={t.linked ? 'Ulangan' : 'Ulanmagan'} hint={t.reports ? 'Hisobotlar va berilgan pul haqida xabar shu Telegramga boradi' : 'Telegramingiz shu akkauntga bog‘lanadi'}>
        <span className="flex flex-wrap items-center justify-end gap-2">
          {t.linked && <Badge tone="green">{t.name ?? 'Ulangan'}</Badge>}
          {t.linked ? <Button size="sm" onClick={() => setAsk(true)}>Uzish</Button>
            : t.enabled ? <Button size="sm" variant="primary" loading={gen.isPending} onClick={() => gen.mutate(undefined)}>Telegramni ulash</Button>
              : <span className="text-xs text-sub">Bot sozlanmagan</span>}
        </span>
      </Item>
      {url && <TelegramLinkModal url={url} text={<>Havolani o‘z telefoningizda oching va botda <b>«Start»</b>ni bosing. Havolani boshqa odamga bermang.</>} onClose={() => { setUrl(null); void q.refetch(); }} />}
      <Confirm open={ask} yes="Uzish" text="Telegram uzilsinmi? Hisobotlar bu Telegramga boshqa bormaydi." loading={unlink.isPending} onNo={() => setAsk(false)} onYes={() => unlink.mutate(undefined)} />
    </Group>
  );
}

interface Device { id: string; name: string; ip: string | null; created_at: string; last_seen_at: string; current: boolean }

/** Kirib turgan qurilmalar ro'yxati, bittalab chiqarib yuborish. */
function Devices({ base }: { base: string }) {
  const q = useQuery({ queryKey: ['devices', base], queryFn: () => http.get<Device[]>(base) });
  const out = useAction((id: string) => http.del(`${base}/${id}`), { invalidate: ['devices', 'staff-accounts'], success: 'Qurilma chiqarib yuborildi' });
  if (!q.data) return <span className="text-sm text-sub">Yuklanmoqda…</span>;
  if (!q.data.length) return <span className="text-sm text-sub">Hozir hech qaysi qurilmadan kirilmagan</span>;
  return (
    <div className="flex flex-col divide-y divide-line">
      {q.data.map((d) => (
        <div key={d.id} className="flex flex-wrap items-center gap-2 py-2 text-sm first:pt-0 last:pb-0">
          <div className="min-w-[180px] flex-1">
            <div className="font-medium">{d.name}</div>
            <div className="text-xs text-sub">IP: {d.ip ?? 'noma’lum'} · kirgan: {dmyhm(d.created_at)} · oxirgi faollik: {dmyhm(d.last_seen_at)}</div>
          </div>
          {d.current ? <Badge tone="blue">Shu qurilma</Badge> : <Button size="sm" variant="ghost" className="text-bad" disabled={out.isPending} onClick={() => out.mutate(d.id)}>Chiqarib yuborish</Button>}
        </div>
      ))}
    </div>
  );
}

/** Xodim paroli: nuqtalar bilan yopiq, ko'z belgisi bilan ochiladi (faqat egasi; o'z parolini tasdiqlaydi). */
function StaffPassword({ id, known }: { id: string; known: boolean }) {
  const [pw, setPw] = useState<string | null>(null);
  const [ask, setAsk] = useState(false);
  const [mine, setMine] = useState('');
  const show = useAction((current?: string) => http.post<{ locked: boolean; password: string | null }>(`/api/staff/${id}/password/show`, current ? { current } : {}), { onDone: (r) => {
    if (r.locked) { setAsk(true); return; }
    setAsk(false); setMine('');
    if (r.password) setPw(r.password); else toast.error('Parol hali noma’lum: xodim qayta kirsa yoki yangi parol berilsa ko‘rinadi');
  } });
  // Ochiq parol ekranda qolib ketmasin.
  useEffect(() => { if (!pw) return; const t = setTimeout(() => setPw(null), 30_000); return () => clearTimeout(t); }, [pw]);
  if (!known) return <div className="text-xs text-faint" title="Xodim qayta kirsa yoki siz yangi parol bersangiz ko‘rinadi">Parol: hali noma’lum</div>;
  return (
    <div className="flex items-center gap-1.5">
      <span className="text-sub">Parol:</span><span className={cx('break-all', pw ? 'font-mono font-medium select-all' : 'tracking-widest')}>{pw ?? '••••••••'}</span>
      <button type="button" disabled={show.isPending} onClick={() => (pw ? setPw(null) : show.mutate(undefined))} aria-label={pw ? 'Parolni yopish' : 'Parolni ko‘rish'} title={pw ? 'Yopish' : 'Ko‘rish'}
        className="grid h-7 w-7 place-items-center rounded text-sub hover:bg-muted hover:text-fg">{pw ? <EyeOff size={15} /> : <Eye size={15} />}</button>
      <Modal open={ask} onClose={() => setAsk(false)} title="Bu siz ekaningizni tasdiqlang" width={400}
        footer={<><Button onClick={() => setAsk(false)}>Bekor qilish</Button><Button variant="primary" disabled={!mine} loading={show.isPending} onClick={() => show.mutate(mine)}>Ko‘rish</Button></>}>
        <form onSubmit={(e) => { e.preventDefault(); if (mine) show.mutate(mine); }}>
          <Field label="O‘zingizning parolingiz" hint="Shu qurilmada 15 daqiqa qayta so‘ralmaydi">{(fid) => <Input id={fid} type="password" autoFocus autoComplete="current-password" value={mine} onChange={(e) => setMine(e.target.value)} />}</Field>
        </form>
      </Modal>
    </div>
  );
}

interface Account { id: string; email: string | null; phone: string | null; last_seen_at: string | null; telegram: boolean; telegram_name: string | null; has_password: boolean; devices: number; device: string | null; ip: string | null }

function Staff() {
  const { members, branches } = useOrg();
  const acc = useQuery({ queryKey: ['staff-accounts'], queryFn: () => http.get<Account[]>('/api/staff') });
  const amap = byId(acc.data);
  const [role, setRole] = useState<Role | ''>('');
  const [open, setOpen] = useState<Member | 'new' | null>(null);
  const bmap = byId(branches);
  const list = members.filter((m) => !role || m.role === role);
  return (
    <div className="flex max-w-5xl flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="m-0 text-lg font-semibold">Xodimlar</h2>
        <Button variant="primary" size="sm" onClick={() => setOpen('new')}><Plus size={15} /> Xodim qo‘shish</Button>
      </div>
      <div className="flex flex-wrap gap-1">
        {ROLE_TABS.map((r) => (
          <button key={r.key} type="button" onClick={() => setRole(r.key)}
            className={cx('h-7 rounded-lg px-2.5 text-[13px] font-medium', role === r.key ? 'bg-nav' : 'text-sub hover:bg-muted')}>{r.label}</button>
        ))}
      </div>
      <Card>
        {list.length === 0 && <Empty>Xodimlar yo‘q</Empty>}
        {list.map((m) => (
          <div key={m.id} className={cx('flex flex-wrap items-center gap-3 border-b border-line px-4 py-3 last:border-b-0', !m.is_active && 'opacity-50')}>
            <span className="grid h-9 w-9 place-items-center rounded-full text-xs font-semibold text-white" style={{ background: m.color }}>{initials(m.full_name)}</span>
            <div className="min-w-[180px] flex-1">
              <div className="font-medium">{m.full_name}</div>
              <div className="text-xs text-sub">{ROLE_LABEL[m.role]}{!m.is_active && ' · faol emas'}</div>
            </div>
            <div className="min-w-[190px] text-[13px]">
              <div className="break-all">{loginOf(amap.get(m.id)) || '—'}</div>
              {m.role !== 'owner' && acc.data && <StaffPassword id={m.id} known={!!amap.get(m.id)?.has_password} />}
              {amap.get(m.id)?.device && <div className="text-xs text-sub">{amap.get(m.id)!.device}{amap.get(m.id)!.devices > 1 && ` va yana ${amap.get(m.id)!.devices - 1} ta`}</div>}
              <div className="text-xs text-sub">{amap.get(m.id)?.last_seen_at ? `Oxirgi faollik: ${dmyhm(amap.get(m.id)!.last_seen_at!)}` : 'Oxirgi faollik: hali yo‘q'}</div>
            </div>
            {acc.data && <Badge tone={amap.get(m.id)?.telegram ? 'green' : 'gray'}>{amap.get(m.id)?.telegram ? `Telegram: ${amap.get(m.id)?.telegram_name ?? 'ulangan'}` : 'Telegram ulanmagan'}</Badge>}
            <div className="flex flex-wrap gap-1">
              {m.role === 'owner' || m.all_branches ? <Badge tone="blue">Barcha filiallar</Badge>
                : m.branch_ids.map((b) => <Badge key={b}>{bmap.get(b)?.name ?? '—'}</Badge>)}
            </div>
            {m.role !== 'owner' && <button type="button" aria-label="Tahrirlash" onClick={() => setOpen(m)} className="text-sub hover:text-fg"><Pencil size={15} /></button>}
          </div>
        ))}
      </Card>
      {open && <StaffModal key={acc.data ? 'ok' : 'wait'} m={open === 'new' ? undefined : open} account={open === 'new' ? undefined : amap.get(open.id)} branches={branches} onClose={() => setOpen(null)} />}
    </div>
  );
}

function StaffModal({ m, account, branches, onClose }: { m?: Member; account?: Account; branches: Branch[]; onClose: () => void }) {
  const { refresh, branch } = useOrg();
  const [f, setF] = useState({
    full_name: m?.full_name ?? '', login: '', password: '', role: (m?.role ?? 'doctor') as Role, color: m?.color ?? COLORS[0]!,
    all_branches: m?.all_branches ?? false, branch_ids: m?.branch_ids ?? [branch.id], is_active: m?.is_active ?? true,
    permissions: (m?.permissions ?? {}) as Partial<Record<Perm, boolean>>,
  });
  const [newPw, setNewPw] = useState('');
  const [newLogin, setNewLogin] = useState(loginOf(account));
  const saveLogin = useAction(() => http.post(`/api/staff/${m!.id}/login`, { login: newLogin }), { invalidate: ['staff-accounts'], success: 'Login o‘zgartirildi' });
  const save = useAction(async () => {
    if (m) {
      return http.patch(`/api/staff/${m.id}`, { full_name: f.full_name, role: f.role, color: f.color, is_active: f.is_active, all_branches: f.all_branches, branch_ids: f.branch_ids, permissions: f.permissions });
    }
    const isEmail = f.login.includes('@');
    return http.post('/api/staff', { full_name: f.full_name, email: isEmail ? f.login : '', phone: isEmail ? '' : f.login, password: f.password, role: f.role, color: f.color, all_branches: f.all_branches, branch_ids: f.branch_ids, permissions: f.permissions });
  }, { invalidate: ['staff-accounts'], success: 'Saqlandi', onDone: () => { void refresh(); onClose(); } });
  const resetPw = useAction(() => http.post(`/api/staff/${m!.id}/password`, { password: newPw }), { invalidate: ['staff-accounts'], success: 'Parol yangilandi', onDone: () => setNewPw('') });
  const permOn = (p: Perm) => (p in f.permissions ? Boolean(f.permissions[p]) : roleDefault(f.role, p));
  const togglePerm = (p: Perm) => {
    const v = !permOn(p);
    const next = { ...f.permissions };
    if (v === roleDefault(f.role, p)) delete next[p]; else next[p] = v;
    setF({ ...f, permissions: next });
  };

  return (
    <Modal open onClose={onClose} title={m ? 'Xodim' : 'Xodim qo‘shish'} width={720}
      footer={<><Button onClick={onClose}>Bekor qilish</Button><Button variant="primary" loading={save.isPending} onClick={() => save.mutate(undefined)}>Saqlash</Button></>}>
      <div className="grid gap-5 md:grid-cols-2">
        <div className="flex flex-col gap-3">
          <Field label="Familiya va ism *">{(id) => <Input id={id} value={f.full_name} onChange={(e) => setF({ ...f, full_name: e.target.value })} />}</Field>
          {!m && <>
            <Field label="Login: telefon yoki email *">{(id) => <Input id={id} value={f.login} placeholder="+998 90 123 45 67" autoComplete="off" onChange={(e) => setF({ ...f, login: e.target.value })} />}</Field>
            <Field label="Parol *" hint="Kamida 8 belgi. Xodim keyin o‘zi o‘zgartiradi.">{(id) => <Input id={id} type="text" autoComplete="new-password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} />}</Field>
          </>}
          <Field label="Lavozimi">{(id) => (
            <Select id={id} value={f.role} onChange={(e) => setF({ ...f, role: e.target.value as Role, permissions: {} })}>
              {(Object.keys(ROLE_LABEL) as Role[]).filter((r) => r !== 'owner').map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
            </Select>)}
          </Field>
          <div className="flex flex-col gap-1">
            <span className="text-[13px] font-medium text-sub">Jadvaldagi rangi</span>
            <div className="flex flex-wrap gap-1.5">
              {COLORS.map((c) => <button key={c} type="button" aria-label={`Rang ${c}`} aria-pressed={f.color === c} onClick={() => setF({ ...f, color: c })}
                className={cx('h-7 w-7 rounded-full', f.color === c && 'ring-2 ring-fg ring-offset-2')} style={{ background: c }} />)}
            </div>
          </div>
          {m && <Switch checked={f.is_active} onChange={(v) => setF({ ...f, is_active: v })} label="Faol (tizimga kira oladi)" />}
          {m && (
            <div className="flex items-end gap-2 border-t border-line pt-3">
              <Field label="Login: telefon yoki email" className="flex-1">{(id) => <Input id={id} autoComplete="off" value={newLogin} onChange={(e) => setNewLogin(e.target.value)} />}</Field>
              <Button disabled={newLogin.trim().length < 3 || newLogin === loginOf(account)} loading={saveLogin.isPending} onClick={() => saveLogin.mutate(undefined)}>O‘zgartirish</Button>
            </div>
          )}
          {m && (
            <div className="flex items-end gap-2">
              <Field label="Yangi parol berish" hint="Kamida 8 belgi. Xodim barcha qurilmalardan chiqadi" className="flex-1">{(id) => <Input id={id} type="text" autoComplete="new-password" value={newPw} onChange={(e) => setNewPw(e.target.value)} />}</Field>
              <Button disabled={newPw.length < 8} loading={resetPw.isPending} onClick={() => resetPw.mutate(undefined)}>Yangilash</Button>
            </div>
          )}
        </div>
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <span className="text-[13px] font-medium text-sub">Filiallar</span>
            <Switch checked={f.all_branches} onChange={(v) => setF({ ...f, all_branches: v })} label="Barcha filiallar" />
            {!f.all_branches && branches.map((b) => (
              <label key={b.id} className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={f.branch_ids.includes(b.id)} onChange={(e) => setF({ ...f, branch_ids: e.target.checked ? [...f.branch_ids, b.id] : f.branch_ids.filter((x) => x !== b.id) })} />{b.name}
              </label>
            ))}
          </div>
          <div className="flex flex-col gap-1">
            <span className="text-[13px] font-medium text-sub">Ruxsatlar</span>
            <span className="text-xs text-faint">Lavozim bo‘yicha belgilanadi; kerak bo‘lsa alohida o‘zgartiring. Qalin yozilgani — lavozimdan farqli.</span>
            <Button size="sm" className="my-1 self-start" disabled={!Object.keys(f.permissions).length} onClick={() => setF({ ...f, permissions: {} })}>Lavozim bo‘yicha standartga qaytarish</Button>
            {ALL_PERMS.map((p) => (
              <label key={p.key} className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={permOn(p.key)} onChange={() => togglePerm(p.key)} />
                <span className={cx(p.key in f.permissions && 'font-medium')}>{p.label}</span>
              </label>
            ))}
          </div>
        </div>
      </div>
      {m && <div className="mt-4 border-t border-line pt-3"><div className="mb-2 text-[13px] font-medium text-sub">Kirib turgan qurilmalar</div><Devices base={`/api/staff/${m.id}/devices`} /></div>}
    </Modal>
  );
}

// ---------------- Filiallar va kabinetlar ----------------
function Branches() {
  const { branches, refresh } = useOrg();
  const rooms = useList<Room>('rooms');
  const [newBranch, setNewBranch] = useState('');
  const [roomName, setRoomName] = useState<Record<string, string>>({});
  const addBranch = useAction(() => db.insert('branches', { name: newBranch.trim(), position: branches.length }), { success: 'Filial qo‘shildi', onDone: () => { setNewBranch(''); void refresh(); } });
  const renBranch = useAction(({ id, name }: { id: string; name: string }) => db.update('branches', id, { name }), { onDone: () => { void refresh(); } });
  const addRoom = useAction((b: string) => db.insert('rooms', { branch_id: b, name: roomName[b]?.trim(), position: (rooms.data ?? []).filter((r) => r.branch_id === b).length }),
    { invalidate: ['rooms'], onDone: (_r) => setRoomName({}) });
  const updRoom = useAction(({ id, patch }: { id: string; patch: Partial<Room> }) => db.update('rooms', id, patch), { invalidate: ['rooms'] });
  return (
    <div className="flex max-w-4xl flex-col gap-3">
      {branches.map((b) => (
        <Card key={b.id} className="flex flex-col gap-3 p-4">
          <input defaultValue={b.name} aria-label="Filial nomi" onBlur={(e) => e.target.value.trim() && e.target.value !== b.name && renBranch.mutate({ id: b.id, name: e.target.value.trim() })}
            className="rounded-md border border-transparent px-1 text-base font-semibold hover:border-line focus:border-primary focus:outline-none" />
          <div className="flex flex-col gap-1.5">
            <span className="text-xs text-sub">Kabinetlar (jadval ustunlari)</span>
            {(rooms.data ?? []).filter((r) => r.branch_id === b.id).map((r) => (
              <div key={r.id} className={cx('flex items-center gap-2', !r.is_active && 'opacity-50')}>
                <input type="color" aria-label="Rang" value={r.color} onChange={(e) => updRoom.mutate({ id: r.id, patch: { color: e.target.value } })} className="h-7 w-7 rounded border-0 bg-transparent" />
                <input defaultValue={r.name} aria-label="Kabinet nomi" onBlur={(e) => e.target.value !== r.name && updRoom.mutate({ id: r.id, patch: { name: e.target.value } })}
                  className="h-8 flex-1 rounded-lg border border-line px-2 text-sm" />
                <button type="button" onClick={() => updRoom.mutate({ id: r.id, patch: { is_active: !r.is_active } })} className="text-xs text-sub hover:text-fg">{r.is_active ? 'Yashirish' : 'Ko‘rsatish'}</button>
              </div>
            ))}
            <div className="flex gap-2">
              <Input value={roomName[b.id] ?? ''} placeholder="Masalan: Kabinet 1" onChange={(e) => setRoomName({ ...roomName, [b.id]: e.target.value })} className="h-8" />
              <Button size="sm" className="h-8" disabled={!roomName[b.id]?.trim()} onClick={() => addRoom.mutate(b.id)}><Plus size={14} /> Kabinet</Button>
            </div>
          </div>
        </Card>
      ))}
      <Card className="flex flex-wrap items-end gap-2 p-4">
        <Field label="Yangi filial" className="min-w-[240px] flex-1">{(id) => <Input id={id} value={newBranch} placeholder="Masalan: Sergeli" onChange={(e) => setNewBranch(e.target.value)} />}</Field>
        <Button variant="primary" disabled={!newBranch.trim()} loading={addBranch.isPending} onClick={() => addBranch.mutate(undefined)}><Plus size={15} /> Filial qo‘shish</Button>
      </Card>
      <p className="m-0 text-xs text-sub">Yangi filial uchun 3 ta kassa (Naqd, Terminal, Click) va asosiy ombor avtomatik yaratiladi.</p>
    </div>
  );
}

// ---------------- Statuslar ----------------
const ST_COLORS = ['#0ea5e9', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899', '#64748b', '#14b8a6'];
function Statuses() {
  const st = useList<PatientStatus>('patient_statuses');
  const [name, setName] = useState('');
  const [color, setColor] = useState(ST_COLORS[0]!);
  const [del, setDel] = useState<PatientStatus | null>(null);
  const add = useAction(() => db.insert('patient_statuses', { name: name.trim(), color, kind: 'manual', position: st.data?.length ?? 0 }), { invalidate: ['patient_statuses'], success: 'Status qo‘shildi', onDone: () => setName('') });
  const upd = useAction(({ id, patch }: { id: string; patch: Partial<PatientStatus> }) => db.update('patient_statuses', id, patch), { invalidate: ['patient_statuses'] });
  const remove = useAction((s: PatientStatus) => db.remove('patient_statuses', s.id), { invalidate: ['patient_statuses'], onDone: () => setDel(null) });
  const manual = (st.data ?? []).filter((s) => s.kind === 'manual');
  const rem = (st.data ?? []).filter((s) => s.kind === 'reminder');
  return (
    <div className="grid max-w-5xl gap-4 md:grid-cols-2">
      <Card className="flex flex-col gap-3 p-5">
        <h2 className="m-0 text-base font-semibold">Yangi status qo‘shish</h2>
        <Field label="Status nomi">{(id) => <Input id={id} value={name} placeholder="Masalan: VIP" onChange={(e) => setName(e.target.value)} />}</Field>
        <div className="flex flex-wrap gap-1.5">{ST_COLORS.map((c) => <button key={c} type="button" aria-label={`Rang ${c}`} aria-pressed={color === c} onClick={() => setColor(c)} className={cx('h-7 w-7 rounded-full', color === c && 'ring-2 ring-fg ring-offset-2')} style={{ background: c }} />)}</div>
        <div><Button variant="primary" disabled={!name.trim()} onClick={() => add.mutate(undefined)}><Plus size={15} /> Qo‘shish</Button></div>
      </Card>
      <Card className="flex flex-col gap-1 p-5">
        <h2 className="m-0 mb-2 text-base font-semibold">Statuslar</h2>
        {manual.length === 0 && <span className="text-sm text-sub">Hali status yo‘q</span>}
        {manual.map((s) => (
          <div key={s.id} className="flex items-center gap-2 py-1">
            <input type="color" aria-label="Rang" value={s.color} onChange={(e) => upd.mutate({ id: s.id, patch: { color: e.target.value } })} className="h-6 w-6 rounded border-0 bg-transparent" />
            <input defaultValue={s.name} aria-label="Nomi" onBlur={(e) => e.target.value !== s.name && upd.mutate({ id: s.id, patch: { name: e.target.value } })} className="h-8 flex-1 rounded-lg border border-transparent px-2 text-sm hover:border-line focus:border-primary focus:outline-none" />
            <button type="button" aria-label="O‘chirish" onClick={() => setDel(s)} className="text-faint hover:text-bad"><Trash2 size={15} /></button>
          </div>
        ))}
        <h2 className="m-0 mt-4 mb-2 text-base font-semibold">Eslatish statuslari</h2>
        {rem.map((s) => (
          <div key={s.id} className="flex items-center gap-2 py-1 text-sm">
            <span className="h-3 w-3 rounded-full" style={{ background: s.color }} />
            <span className="flex-1">{s.name}</span>
            <input type="number" min={1} aria-label="Oy" defaultValue={s.reminder_months ?? 1} onBlur={(e) => upd.mutate({ id: s.id, patch: { reminder_months: Math.max(1, Number(e.target.value) || 1) } })} className="h-8 w-16 rounded-lg border border-line px-2 text-right" /> oy
          </div>
        ))}
      </Card>
      <Confirm open={!!del} danger yes="O‘chirish" text={`«${del?.name}» statusi o‘chirilsinmi?`} onNo={() => setDel(null)} onYes={() => del && remove.mutate(del)} />
    </div>
  );
}

// ---------------- Prays ----------------
const PCOL: [string, string][] = [['#ece3fb', '#cdbdf0'], ['#e4e6f8', '#c5c9ef'], ['#d9eefb', '#aed6f1'], ['#dff4e6', '#b6e2c4'], ['#fdece2', '#f4c9ad'], ['#fdf4da', '#f0dc9c']];

/** Kiritilgan qiymatni yozishni to'xtatgandan keyin saqlaydi. */
function useSaver(save: (v: string) => void, delay = 600) {
  const t = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(t.current), []);
  return (v: string) => { clearTimeout(t.current); t.current = setTimeout(() => save(v), delay); };
}

function Price() {
  const { org } = useOrg();
  const cats = useList<PriceCategory>('price_categories');
  const items = useList<PriceItem>('price_items', { archived: false });
  const [del, setDel] = useState<PriceCategory | null>(null);
  const addCat = useAction(() => db.insert('price_categories', { name: 'Yangi kategoriya', color_idx: (cats.data?.length ?? 0) % PCOL.length, position: cats.data?.length ?? 0 }), { invalidate: ['price_categories'] });
  const updCat = useAction(({ id, patch }: { id: string; patch: Partial<PriceCategory> }) => db.update('price_categories', id, patch), { invalidate: ['price_categories'] });
  const removeCat = useAction((c: PriceCategory) => db.remove('price_categories', c.id), { invalidate: ['price_categories', 'price_items'], onDone: () => setDel(null) });
  const addItem = useAction((c: string) => db.insert('price_items', { category_id: c, name: '', price: 0, position: (items.data ?? []).filter((i) => i.category_id === c).length }), { invalidate: ['price_items'] });
  const delItem = useAction((i: PriceItem) => db.update('price_items', i.id, { archived: true }), { invalidate: ['price_items'] });

  return (
    <div className="flex max-w-[1380px] flex-col gap-3">
      <div className="flex flex-wrap items-baseline gap-3">
        <h2 className="m-0 text-lg font-semibold">Prays</h2>
        <span className="text-[13px] text-sub">Nomi, kodi, narxi va shifokor ulushini shu yerning o‘zida o‘zgartiring — o‘zgarishlar darhol saqlanadi.
          Ulush bo‘sh bo‘lsa — umumiy {org.doctor_share_percent ?? 30}% (Sozlamalar → Maosh).</span>
      </div>
      {cats.data?.length === 0 && <Card><Empty>Prays bo‘sh. Birinchi kategoriyani qo‘shing.</Empty></Card>}
      {(cats.data ?? []).map((c) => {
        const col = PCOL[c.color_idx % PCOL.length]!;
        const its = (items.data ?? []).filter((i) => i.category_id === c.id);
        return (
          <section key={c.id} className="rounded-md" style={{ border: `1px solid ${col[1]}`, background: col[0] }}>
            <div className="flex items-center gap-2.5 py-2 pr-2 pl-3">
              <span title="Tartib" className="grid w-6 place-items-center text-sub"><Menu size={18} /></span>
              <CatName c={c} onSave={(name) => updCat.mutate({ id: c.id, patch: { name } })} />
              <button type="button" onClick={() => updCat.mutate({ id: c.id, patch: { color_idx: (c.color_idx + 1) % PCOL.length } })} aria-label="Kategoriya rangini o‘zgartirish" title="Rangini o‘zgartirish" className="grid h-8 w-8 place-items-center text-sub"><Palette size={20} /></button>
              <button type="button" onClick={() => setDel(c)} aria-label="Kategoriyani o‘chirish" title="Kategoriyani o‘chirish" className="grid h-8 w-8 place-items-center text-sub"><Trash2 size={18} /></button>
            </div>
            <div className="flex flex-col pr-2 pb-2.5 pl-3">
              {its.length > 0 && (
                <div className="ml-[34px] mr-10 grid text-[11px] text-sub uppercase" style={{ gridTemplateColumns: PRICE_COLS }}>
                  <span className="px-1.5">Xizmat</span><span className="px-1.5">Kod</span><span className="px-1.5 text-right">Narx</span><span className="px-1.5">Shifokor ulushi</span><span className="px-1.5 text-right">Shifokorga</span>
                </div>
              )}
              {its.map((i) => <PriceRow key={i.id} i={i} col={col[1]} defPct={org.doctor_share_percent ?? 30} onDelete={() => delItem.mutate(i)} />)}
              <button type="button" onClick={() => addItem.mutate(c.id)}
                className="mt-2 ml-[34px] inline-flex h-8 items-center gap-2 self-start rounded bg-white px-3 text-sm shadow-[0_1px_2px_rgba(7,18,30,.08)]">
                <Plus size={16} className="text-[#3d4858]" /> Prays pozitsiyasini qo‘shish
              </button>
            </div>
          </section>
        );
      })}
      <button type="button" onClick={() => addCat.mutate(undefined)} className="inline-flex h-[38px] items-center gap-2 self-start rounded-md border border-dashed border-faint bg-white px-4 text-sm">
        <Plus size={16} className="text-[#3d4858]" /> Kategoriya qo‘shish
      </button>
      <Confirm open={!!del} danger yes="O‘chirish" text={`«${del?.name}» kategoriyasi va undagi barcha xizmatlar o‘chiriladi. Avval yopilgan aktlarga ta’sir qilmaydi.`}
        onNo={() => setDel(null)} onYes={() => del && removeCat.mutate(del)} loading={removeCat.isPending} />
    </div>
  );
}

function CatName({ c, onSave }: { c: PriceCategory; onSave: (v: string) => void }) {
  const [v, setV] = useState(c.name);
  const save = useSaver((x) => x.trim() && onSave(x.trim()));
  return (
    <>
      <label className="sr-only" htmlFor={`pc-${c.id}`}>Kategoriya nomi</label>
      <input id={`pc-${c.id}`} value={v} onChange={(e) => { setV(e.target.value); save(e.target.value); }}
        className="h-8 min-w-0 flex-1 rounded border border-transparent bg-transparent px-1.5 text-[17px] font-semibold focus:border-[#9aa3ad] focus:outline-none" />
    </>
  );
}

const PRICE_COLS = 'minmax(0,1fr) 80px 150px 170px 120px';
function PriceRow({ i, col, defPct, onDelete }: { i: PriceItem; col: string; defPct: number; onDelete: () => void }) {
  const [f, setF] = useState({ name: i.name, code: i.code ?? '', price: String(i.price), share: i.doctor_share == null ? '' : String(Number(i.doctor_share)), stype: (i.doctor_share_type ?? 'pct') as 'pct' | 'sum' });
  const upd = useAction((patch: Partial<PriceItem>) => db.update('price_items', i.id, patch), { invalidate: ['price_items'] });
  const saveName = useSaver((v) => upd.mutate({ name: v }));
  const saveCode = useSaver((v) => upd.mutate({ code: v || null }));
  const savePrice = useSaver((v) => upd.mutate({ price: Math.max(0, Math.round(Number(v) || 0)) }));
  // Shifokor ulushi: bo'sh — umumiy foiz; % (0–100) yoki 1 tish uchun so'm.
  const shareOf = (v: string, t: 'pct' | 'sum') => (v.trim() === '' ? { doctor_share: null, doctor_share_type: null }
    : { doctor_share: t === 'pct' ? Math.min(100, Math.max(0, Number(v) || 0)) : Math.max(0, Math.round(Number(v) || 0)), doctor_share_type: t });
  const saveShare = useSaver((v) => upd.mutate(shareOf(v, f.stype)));
  const price = Number(f.price) || 0, sv = Number(f.share) || 0;
  const docAmt = f.share.trim() === '' ? Math.round((price * defPct) / 100) : f.stype === 'pct' ? Math.round((price * Math.min(sv, 100)) / 100) : sv;
  const cell = { borderLeft: `1px solid ${col}` };
  return (
    <div className="flex items-center gap-2.5">
      <span title="Tartib" className="grid w-6 place-items-center text-sub"><Menu size={18} /></span>
      <div className="grid min-w-0 flex-1 items-center bg-white/60" style={{ gridTemplateColumns: PRICE_COLS, border: `1px solid ${col}`, borderTop: 0 }}>
        <input aria-label="Xizmat nomi" value={f.name} placeholder="Xizmat nomi" onChange={(e) => { setF({ ...f, name: e.target.value }); saveName(e.target.value); }} className="h-[30px] min-w-0 bg-transparent px-1.5 text-sm outline-none" />
        <input aria-label="Kod" placeholder="Kod" value={f.code} onChange={(e) => { setF({ ...f, code: e.target.value }); saveCode(e.target.value); }} className="h-[30px] min-w-0 bg-transparent px-1.5 text-sm outline-none" style={cell} />
        <span className="flex items-center gap-1 pr-1.5" style={cell}>
          <input type="number" min={0} aria-label="Narx" value={f.price} onChange={(e) => { setF({ ...f, price: e.target.value }); savePrice(e.target.value); }} className="h-[30px] w-full min-w-0 bg-transparent px-1 text-right text-sm outline-none" />
          <span className="text-[13px] text-[#3d4858]">so‘m</span>
        </span>
        <span className="flex items-center gap-1 pr-1" style={cell}>
          <input type="number" min={0} max={f.stype === 'pct' ? 100 : undefined} aria-label={`${i.name || 'Xizmat'}: shifokor ulushi`} placeholder={`${defPct}%`} value={f.share}
            onChange={(e) => { setF({ ...f, share: e.target.value }); saveShare(e.target.value); }} className="h-[30px] w-full min-w-0 bg-transparent px-1 text-right text-sm outline-none placeholder:text-faint" />
          <span role="radiogroup" aria-label="Ulush turi" className="flex flex-none rounded bg-white p-px ring-1 ring-line">
            {(['pct', 'sum'] as const).map((t) => (
              <button key={t} type="button" role="radio" aria-checked={f.stype === t}
                onClick={() => { setF({ ...f, stype: t }); if (f.share.trim() !== '') upd.mutate(shareOf(f.share, t)); }}
                className={cx('h-6 min-w-7 rounded-sm px-1 text-xs', f.stype === t ? 'bg-primary font-semibold text-white' : 'text-sub')}>{t === 'pct' ? '%' : 'so‘m'}</button>
            ))}
          </span>
        </span>
        <span title={f.share.trim() === '' ? `Umumiy ${defPct}%` : f.stype === 'sum' ? '1 tish uchun' : 'Narxdan foiz'} className={cx('flex items-center justify-end px-1.5 text-sm whitespace-nowrap', f.share.trim() === '' ? 'text-faint' : 'font-medium text-[#5b21b6]')} style={cell}>{money(docAmt)} so‘m</span>
      </div>
      <button type="button" onClick={onDelete} aria-label="Pozitsiyani o‘chirish" title="O‘chirish" className="grid h-[30px] w-[30px] place-items-center text-sub"><Trash2 size={17} /></button>
    </div>
  );
}
