import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { DoorOpen, Plus, Save, Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import { useToast } from '@/components/ui/toast';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Input, Select } from '@/components/ui/form';
import { PageHeader, Skeleton, EmptyState } from '@/components/ui/misc';
import { WEEKDAYS } from '@/lib/utils';

export default function CabinHours() {
  const toast = useToast(); const qc = useQueryClient();
  const q = useQuery({ queryKey: ['prof', 'cabin'], queryFn: () => api.get('/professor/cabin') });
  const [rows, setRows] = useState([]);
  useEffect(() => { if (q.data) setRows(q.data.hours.map((h) => ({ ...h }))); }, [q.data]);
  const save = useMutation({ mutationFn: () => api.put('/professor/cabin/hours', { hours: rows.map((r) => ({ weekday: +r.weekday, start: r.start, end: r.end })) }), onSuccess: () => { toast.success('Cabin hours saved', 'Students can see them immediately.'); qc.invalidateQueries({ queryKey: ['prof', 'cabin'] }); }, onError: (e) => toast.error(e.message, e.details?.map((d) => d.message).join(' · ')) });
  const set = (i, k, v) => setRows((r) => r.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
  const bad = rows.some((r) => !r.start || !r.end || r.end <= r.start);
  if (q.isLoading) return <Skeleton className="h-72" />;
  return (
    <>
      <PageHeader title="Cabin hours" description="Tell students when you are available for consultation." actions={<Button onClick={() => save.mutate()} loading={save.isPending} disabled={bad}><Save className="h-4 w-4" />Save hours</Button>} />
      <div className="grid gap-4 lg:grid-cols-[320px_1fr]">
        <Card className="self-start"><CardContent className="space-y-1">
          <div className="grid h-10 w-10 place-items-center rounded-lg bg-primary/10 text-primary"><DoorOpen className="h-5 w-5" /></div>
          {q.data.cabin ? <><p className="pt-2 text-lg font-semibold">{q.data.cabin.name}</p><p className="text-sm text-muted-foreground">{[q.data.cabin.building, q.data.cabin.floor && `Floor ${q.data.cabin.floor}`].filter(Boolean).join(' · ') || 'Location not set'}</p></> : <p className="pt-2 text-sm text-muted-foreground">No cabin assigned yet — ask the administrator.</p>}
        </CardContent></Card>
        <Card>
          <CardHeader><div><CardTitle>Weekly consultation slots</CardTitle><CardDescription>Slots on the same day cannot overlap</CardDescription></div><Button size="sm" variant="outline" onClick={() => setRows((r) => [...r, { weekday: 1, start: '10:00', end: '11:00' }])}><Plus className="h-3.5 w-3.5" />Add slot</Button></CardHeader>
          <CardContent className="space-y-2">
            {rows.length === 0 && <EmptyState title="No slots yet" hint="Add the times students can find you in your cabin." />}
            {rows.map((r, i) => (
              <div key={i} className="grid grid-cols-[1fr_auto_auto_auto] items-center gap-2 sm:grid-cols-[160px_130px_130px_auto]">
                <Select value={r.weekday} onChange={(e) => set(i, 'weekday', e.target.value)} aria-label="Weekday">{WEEKDAYS.map((d, n) => <option key={d} value={n}>{d}</option>)}</Select>
                <Input type="time" value={r.start} onChange={(e) => set(i, 'start', e.target.value)} aria-label="Start" />
                <Input type="time" value={r.end} onChange={(e) => set(i, 'end', e.target.value)} aria-label="End" className={r.end <= r.start ? 'border-destructive' : ''} />
                <Button size="icon" variant="ghost" onClick={() => setRows((x) => x.filter((_, j) => j !== i))} aria-label="Remove slot"><Trash2 className="h-4 w-4 text-destructive" /></Button>
              </div>
            ))}
          </CardContent>
        </Card>
      </div>
    </>
  );
}
