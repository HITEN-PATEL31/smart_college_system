import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, ListChecks, Lock } from 'lucide-react';
import { api } from '@/lib/api';
import { useToast } from '@/components/ui/toast';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { EmptyState, PageHeader, Skeleton } from '@/components/ui/misc';
import { SyllabusLink, ltp } from '@/components/SyllabusLink';
import { cn } from '@/lib/utils';

function Group({ g }) {
  const toast = useToast(); const qc = useQueryClient();
  const need = Math.min(g.pick_count, g.options.length);
  const [picked, setPicked] = useState(() => g.options.filter((o) => o.mine).map((o) => o.id));
  const save = useMutation({ mutationFn: () => api.post('/student/electives', { groupId: g.id, subjectIds: picked }), onSuccess: () => { toast.success('Your choice is saved'); qc.invalidateQueries({ queryKey: ['stu', 'electives'] }); }, onError: (e) => toast.error(e.message) });
  const toggle = (id) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : need === 1 ? [id] : p.length < need ? [...p, id] : p));
  const same = picked.length === g.options.filter((o) => o.mine).length && g.options.filter((o) => o.mine).every((o) => picked.includes(o.id));
  return (
    <Card>
      <CardHeader><div><CardTitle className="flex items-center gap-2">{g.name}{g.complete && <Badge tone="success"><CheckCircle2 className="h-3 w-3" />chosen</Badge>}{!g.open && <Badge tone="neutral"><Lock className="h-3 w-3" />closed</Badge>}</CardTitle>
        <CardDescription>Choose {need} subject{need > 1 ? 's' : ''} — {picked.length} of {need} selected.</CardDescription></div></CardHeader>
      <CardContent className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          {g.options.map((o) => {
            const on = picked.includes(o.id); const full = o.left === 0 && !o.mine;
            return (
              <div key={o.id} className={cn('rounded-xl border transition', on ? 'border-primary bg-primary/5 ring-1 ring-primary/30' : 'hover:bg-muted/50', (!g.open || full) && 'opacity-60')}>
                <button type="button" disabled={!g.open || full} onClick={() => toggle(o.id)} className={cn('w-full p-3 text-left', (!g.open || full) && 'cursor-not-allowed')}>
                  <div className="flex items-start justify-between gap-2"><div><p className="font-medium">{o.name}</p><p className="font-mono text-[11px] text-muted-foreground">{o.code} · {o.credits} credits{ltp(o) ? ` · ${ltp(o)} h/wk` : ''}</p></div>{on && <CheckCircle2 className="h-5 w-5 text-primary" />}</div>
                  <p className="mt-2 text-xs text-muted-foreground">{o.professor ? `Taught by ${o.professor}` : 'Teacher to be announced'}</p>
                  {o.seats != null && <p className={cn('mt-1 text-xs', full ? 'text-destructive' : 'text-muted-foreground')}>{full ? 'Full' : `${o.left} of ${o.seats} seats left`}</p>}
                </button>
                {o.syllabusUrl && <div className="border-t px-3 py-1.5"><SyllabusLink url={o.syllabusUrl} /></div>}
              </div>
            );
          })}
        </div>
        {g.open && <Button loading={save.isPending} disabled={picked.length !== need || same} onClick={() => save.mutate()}>Save my choice</Button>}
      </CardContent>
    </Card>
  );
}

/** Semesters where the student chooses between subjects (set up by the administrator under Semesters). */
export default function Electives() {
  const q = useQuery({ queryKey: ['stu', 'electives'], queryFn: () => api.get('/student/electives') });
  if (q.isLoading) return <Skeleton className="h-64" />;
  const d = q.data;
  return (
    <>
      <PageHeader title="Choose subjects" description={`Semester ${d.semester}: ${d.core.subjects} compulsory subjects (${d.core.credits} credits) plus the choices below.`} />
      {d.core.list?.length > 0 && (
        <Card className="mb-4">
          <CardHeader><div><CardTitle>Compulsory subjects</CardTitle><CardDescription>Everyone in your semester takes these.</CardDescription></div></CardHeader>
          <CardContent><div className="overflow-hidden rounded-lg border"><table className="w-full text-sm"><tbody className="divide-y">
            {d.core.list.map((x) => <tr key={x.code}><td className="px-3 py-2 font-mono text-xs">{x.code}</td><td className="px-3 py-2">{x.name}</td><td className="px-3 py-2 text-xs text-muted-foreground">{ltp(x) ? `${ltp(x)} h/wk` : ''}</td><td className="px-3 py-2"><SyllabusLink url={x.syllabus_url} /></td><td className="tabular px-3 py-2 text-right">{x.credits} cr</td></tr>)}
          </tbody></table></div></CardContent>
        </Card>
      )}
      {d.groups.length === 0 ? <EmptyState icon={ListChecks} title="Nothing to choose this semester" hint="All your subjects this semester are compulsory." /> : <div className="space-y-4">{d.groups.map((g) => <Group key={`${g.id}-${g.options.map((o) => o.mine).join('')}`} g={g} />)}</div>}
    </>
  );
}
