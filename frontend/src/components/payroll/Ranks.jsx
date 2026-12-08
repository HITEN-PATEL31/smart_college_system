import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Crown, Pencil, Plus, Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import { useToast } from '@/components/ui/toast';
import { Button } from '@/components/ui/button';
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select, Switch } from '@/components/ui/form';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/misc';
import { money } from '@/lib/utils';

const blank = { name: '', staffType: 'faculty', level: 2, isHead: false, baseSalary: '', incrementPercent: 3, hraPercent: 20, daPercent: 10, active: true };

export function Ranks() {
  const toast = useToast(); const qc = useQueryClient();
  const q = useQuery({ queryKey: ['pay', 'ranks'], queryFn: () => api.get('/payroll/ranks') });
  const [f, setF] = useState(null); const [id, setId] = useState(null);
  const inv = () => qc.invalidateQueries({ queryKey: ['pay'] });
  const body = () => ({ name: f.name, staffType: f.staffType, incrementPercent: +f.incrementPercent, level: +f.level, isHead: f.isHead, baseSalary: +f.baseSalary, hraPercent: +f.hraPercent, daPercent: +f.daPercent, active: f.active });
  const save = useMutation({ mutationFn: () => (id ? api.put(`/payroll/ranks/${id}`, body()) : api.post('/payroll/ranks', body())), onSuccess: () => { toast.success('Rank saved'); setF(null); inv(); }, onError: (e) => toast.error(e.message, e.code === 'DUPLICATE' ? 'A rank with that name exists' : undefined) });
  const rm = useMutation({ mutationFn: (rid) => api.del(`/payroll/ranks/${rid}`), onSuccess: inv, onError: toast.error });
  return (
    <Card>
      <CardHeader><div><CardTitle>Ranks & pay scales</CardTitle><CardDescription>Entry salary of each rank for faculty and lab staff. Pay then grows by the rank's yearly increment for every year of service, so recent joiners earn less and 10–20 year veterans earn more. Editing a scale never changes current pay — use “Apply pay scale” on the person.</CardDescription></div><Button onClick={() => { setId(null); setF(blank); }}><Plus className="h-4 w-4" />Rank</Button></CardHeader>
      {q.isLoading ? <CardContent><Skeleton className="h-40" /></CardContent> : (
        <ul className="divide-y">{q.data.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
            <div className="flex items-center gap-3"><span className="grid h-8 w-8 place-items-center rounded-lg bg-primary/10 text-xs font-bold text-primary">L{r.level}</span>
              <div><p className="flex items-center gap-2 font-medium">{r.name}{r.is_head && <Badge tone="accent"><Crown className="h-3 w-3" />one per department</Badge>}{!r.active && <Badge>inactive</Badge>}</p><p className="text-xs text-muted-foreground">{r.staff_type === 'lab' ? 'Lab' : 'Faculty'} · entry basic {money(r.base_salary)} · +{r.increment_percent}%/year · HRA {r.hra_percent}% · DA {r.da_percent}% · {r.holders} staff</p></div></div>
            <div className="flex gap-1"><Button size="sm" variant="ghost" onClick={() => { setId(r.id); setF({ name: r.name, staffType: r.staff_type, incrementPercent: r.increment_percent, level: r.level, isHead: r.is_head, baseSalary: r.base_salary, hraPercent: r.hra_percent, daPercent: r.da_percent, active: r.active }); }}><Pencil className="h-3.5 w-3.5" />Edit</Button>
              <Button size="icon" variant="ghost" aria-label="Delete" disabled={r.holders > 0} title={r.holders ? 'Reassign its professors first' : 'Delete'} onClick={() => confirm(`Delete ${r.name}?`) && rm.mutate(r.id)}><Trash2 className="h-4 w-4 text-destructive" /></Button></div>
          </li>))}</ul>)}
      <Dialog open={!!f} onClose={() => setF(null)} title={id ? 'Edit rank' : 'New rank'} footer={<Button loading={save.isPending} disabled={!f?.name || !f?.baseSalary} onClick={() => save.mutate()}>Save</Button>}>
        {f && <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name" className="sm:col-span-2"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Senior Professor" /></Field>
          <Field label="Staff family"><Select value={f.staffType} onChange={(e) => setF({ ...f, staffType: e.target.value })}><option value="faculty">Faculty (teaching)</option><option value="lab">Lab assistant</option></Select></Field>
          <Field label="Yearly increment (%)" hint="Added for each completed year of service"><Input type="number" min={0} max={30} step={0.5} value={f.incrementPercent} onChange={(e) => setF({ ...f, incrementPercent: e.target.value })} /></Field>
          <Field label="Seniority level" hint="Higher = more senior (1-20)"><Input type="number" min={1} max={20} value={f.level} onChange={(e) => setF({ ...f, level: e.target.value })} /></Field>
          <Field label="Entry basic (₹) — at joining"><Input type="number" min={0} value={f.baseSalary} onChange={(e) => setF({ ...f, baseSalary: e.target.value })} /></Field>
          <Field label="HRA (% of basic)"><Input type="number" min={0} max={100} value={f.hraPercent} onChange={(e) => setF({ ...f, hraPercent: e.target.value })} /></Field>
          <Field label="DA (% of basic)"><Input type="number" min={0} max={100} value={f.daPercent} onChange={(e) => setF({ ...f, daPercent: e.target.value })} /></Field>
          <div className="flex items-center justify-between rounded-lg border p-3 sm:col-span-2"><div><p className="text-sm font-medium">Department head (HOD-type)</p><p className="text-xs text-muted-foreground">Only one professor per department can hold it</p></div><Switch checked={f.isHead} onChange={(v) => setF({ ...f, isHead: v })} label="Head role" /></div>
          <div className="flex items-center justify-between rounded-lg border p-3 sm:col-span-2"><p className="text-sm font-medium">Active (can be assigned)</p><Switch checked={f.active} onChange={(v) => setF({ ...f, active: v })} label="Active" /></div>
        </div>}
      </Dialog>
    </Card>
  );
}
