import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Building, Clock, DoorOpen, Plus, Trash2, UserRound } from 'lucide-react';
import { api } from '@/lib/api';
import { useToast } from '@/components/ui/toast';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/form';
import { Badge } from '@/components/ui/badge';
import { PageHeader, Skeleton, EmptyState } from '@/components/ui/misc';
import { WEEKDAYS } from '@/lib/utils';

export default function CabinManager() {
  const qc = useQueryClient(); const toast = useToast();
  const cabins = useQuery({ queryKey: ['admin', 'cabins'], queryFn: () => api.get('/admin/cabins') });
  const profs = useQuery({ queryKey: ['admin', 'professors'], queryFn: () => api.get('/admin/professors') });
  const inv = () => { qc.invalidateQueries({ queryKey: ['admin', 'cabins'] }); qc.invalidateQueries({ queryKey: ['admin', 'professors'] }); };
  const [open, setOpen] = useState(false); const [f, setF] = useState({ name: '', building: '', floor: '' });

  const create = useMutation({ mutationFn: () => api.post('/admin/cabins', { name: f.name, ...(f.building && { building: f.building }), ...(f.floor && { floor: f.floor }) }), onSuccess: () => { setOpen(false); setF({ name: '', building: '', floor: '' }); inv(); }, onError: toast.error });
  const remove = useMutation({ mutationFn: (id) => api.del(`/admin/cabins/${id}`), onSuccess: inv, onError: toast.error });
  const assign = useMutation({ mutationFn: ({ profId, cabinId }) => api.put(`/admin/professors/${profId}/cabin`, { cabinId }), onSuccess: () => { toast.success('Cabin assignment updated'); inv(); }, onError: toast.error });

  const unassigned = (profs.data || []).filter((p) => !p.cabin_id);
  const list = cabins.data || [];
  return (
    <>
      <PageHeader title="Cabin manager" description="Assign faculty cabins; professors set their own consultation hours, which students then see."
        actions={<Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" />New cabin</Button>} />
      {cabins.isLoading ? <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-40" />)}</div>
        : list.length === 0 ? <EmptyState icon={DoorOpen} title="No cabins yet" hint="Create a cabin, then assign a professor to it." />
        : (
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {list.map((c) => (
              <Card key={c.id}><CardContent className="space-y-3">
                <div className="flex items-start justify-between">
                  <div><p className="flex items-center gap-2 text-base font-semibold"><DoorOpen className="h-4 w-4 text-primary" />{c.name}</p><p className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground"><Building className="h-3 w-3" />{[c.building, c.floor && `Floor ${c.floor}`].filter(Boolean).join(' · ') || 'No location set'}</p></div>
                  <Badge tone={c.professor_id ? 'success' : 'neutral'}>{c.professor_id ? 'occupied' : 'vacant'}</Badge>
                </div>
                {c.professor_id ? (
                  <div className="flex items-center justify-between rounded-md bg-muted/60 px-3 py-2"><span className="flex items-center gap-2 text-sm"><UserRound className="h-4 w-4 text-muted-foreground" />{c.professor_name}</span><button className="text-xs text-destructive hover:underline" onClick={() => assign.mutate({ profId: c.professor_id, cabinId: null })}>Unassign</button></div>
                ) : (
                  <Select value="" onChange={(e) => e.target.value && assign.mutate({ profId: e.target.value, cabinId: c.id })} aria-label={`Assign professor to ${c.name}`}>
                    <option value="">Assign a professor…</option>{unassigned.map((p) => <option key={p.id} value={p.id}>{p.full_name} ({p.dept_code})</option>)}
                  </Select>
                )}
                <div className="space-y-1">
                  <p className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground"><Clock className="h-3 w-3" />Consultation hours</p>
                  {c.hours.length ? <div className="flex flex-wrap gap-1.5">{c.hours.map((h, i) => <span key={i} className="rounded border bg-card px-1.5 py-0.5 text-[11px]">{WEEKDAYS[h.weekday].slice(0, 3)} {h.start}–{h.end}</span>)}</div> : <p className="text-xs text-muted-foreground">Not set yet</p>}
                </div>
                {!c.professor_id && <button className="flex items-center gap-1 text-xs text-destructive hover:underline" onClick={() => confirm(`Delete ${c.name}?`) && remove.mutate(c.id)}><Trash2 className="h-3 w-3" />Delete cabin</button>}
              </CardContent></Card>
            ))}
          </div>
        )}
      <Dialog open={open} onClose={() => setOpen(false)} title="New cabin" footer={<Button loading={create.isPending} disabled={!f.name} onClick={() => create.mutate()}>Create</Button>}>
        <div className="grid gap-4 sm:grid-cols-2"><Field label="Cabin name" className="sm:col-span-2"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="C-204" /></Field><Field label="Building"><Input value={f.building} onChange={(e) => setF({ ...f, building: e.target.value })} /></Field><Field label="Floor"><Input value={f.floor} onChange={(e) => setF({ ...f, floor: e.target.value })} /></Field></div>
      </Dialog>
    </>
  );
}
