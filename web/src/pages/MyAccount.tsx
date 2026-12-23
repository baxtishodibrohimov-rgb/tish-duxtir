import { useOrg } from '@/lib/auth';
import { useTitle } from '@/lib/router';
import { StaffProfile } from './StaffLedger';

/** «Mening hisobim»: shifokor yoki hamshira faqat o'z ishlari, ulushi va olgan pulini ko'radi. */
export function MyAccount() {
  useTitle('Mening hisobim');
  const { me } = useOrg();
  return (
    <div className="flex flex-col gap-4 p-4 md:p-6">
      <h1 className="m-0 text-2xl font-semibold tracking-[-0.02em] md:text-3xl">Mening hisobim</h1>
      <StaffProfile mine kind={me.role === 'assistant' ? 'assistant' : 'doctor'} />
    </div>
  );
}
