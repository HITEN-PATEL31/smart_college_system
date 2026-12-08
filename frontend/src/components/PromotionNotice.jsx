import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { GraduationCap, X } from 'lucide-react';
import { api } from '@/lib/api';

const TEXT = {
  promoted: (n) => `Congratulations! You have been promoted to semester ${n.to_semester}.`,
  graduated: () => 'Congratulations! You have completed your final semester.',
  detained: (n) => `You have been detained in semester ${n.to_semester}. Please contact your class teacher or the office.`,
  demoted: (n) => `Your semester has been changed to semester ${n.to_semester}. Please contact the office if you have questions.`,
};

/** Tells a student what the administrator decided about their promotion, until they close it. */
export function PromotionNotice() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['stu', 'promotion'], queryFn: () => api.get('/student/promotion'), refetchOnWindowFocus: true });
  const seen = useMutation({ mutationFn: (id) => api.post(`/student/promotion/${id}/seen`), onSuccess: () => qc.setQueryData(['stu', 'promotion'], null) });
  const n = q.data;
  if (!n) return null;
  const good = n.action === 'promoted' || n.action === 'graduated';
  return (
    <div role="status" className={`mb-4 flex items-start gap-3 rounded-xl border px-4 py-3 text-sm print:hidden ${good ? 'border-success/40 bg-success/10' : 'border-warning/40 bg-warning/10'}`}>
      <GraduationCap className="mt-0.5 h-5 w-5 shrink-0" />
      <p className="flex-1 font-medium">{TEXT[n.action](n)}</p>
      <button aria-label="Dismiss" onClick={() => seen.mutate(n.id)} className="rounded p-0.5 hover:bg-foreground/10"><X className="h-4 w-4" /></button>
    </div>
  );
}
