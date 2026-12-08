// Rasm agenti: "Rasm olish" sessiyasi (rentgen va foto avtomatik bemor kartasiga tushadi).
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useMutation } from '@tanstack/react-query';
import { http } from './api';
import { useOrg } from './auth';

export interface CaptureSession { id: string; patient_id: string; patient_name: string; card_number: string; started_at: string; xray: number; photo: number }
export interface CaptureActive { agents: number; online?: number; session: CaptureSession | null; inbox: number; scans?: { scan: number; cbct: number } }

/** Joriy filialdagi sessiya va "Kelgan rasmlar" soni. Agent ulanmagan bo'lsa — so'rov kamdan-kam takrorlanadi. */
export function useCapture() {
  const { branch } = useOrg();
  const qc = useQueryClient();
  const key = ['capture', 'active', branch.id];
  const q = useQuery({
    queryKey: key,
    queryFn: () => http.get<CaptureActive>(`/api/capture/active?branch=${branch.id}`),
    refetchInterval: (s) => (s.state.data?.session ? 5000 : 60_000),
    refetchOnWindowFocus: true,
  });
  const onDone = () => { void qc.invalidateQueries({ queryKey: ['capture'] }); void qc.invalidateQueries({ queryKey: ['record_files'] }); };
  const onError = (e: unknown) => toast.error(e instanceof Error ? e.message : String(e));
  const start = useMutation({ mutationFn: (patientId: string) => http.post('/api/capture/start', { patient_id: patientId, branch_id: branch.id }), onSuccess: onDone, onError });
  const stop = useMutation({ mutationFn: () => http.post('/api/capture/stop', { branch_id: branch.id }), onSuccess: onDone, onError });
  return { data: q.data, start, stop };
}
