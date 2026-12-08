import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Layers, Link2, ListChecks, Pencil, Plus, Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import { useToast } from '@/components/ui/toast';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select, Switch } from '@/components/ui/form';
import { Badge } from '@/components/ui/badge';
import { EmptyState, PageHeader, Skeleton } from '@/components/ui/misc';
import { SyllabusLink, ltp } from '@/components/SyllabusLink';
import { cn } from '@/lib/utils';

/** Semesters of each department: link subjects (from the Subjects tab) and make some of them a choice between options. */
export default function Semesters() {
  const toast = useToast(); const qc = useQueryClient();
  const depts = useQuery({ queryKey: ['admin', 'departments'], queryFn: () => api.get('/admin/departments') });
  const [deptId, setDeptId] = useState(''); const [sel, setSel] = useState(null);
  const dept = deptId || String(depts.data?.[0]?.id ?? '');
  const list = useQuery({ queryKey: ['admin', 'semesters', dept], queryFn: () => api.get('/admin/semesters', { deptId: dept }), enabled: !!dept });
  const selected = sel && list.data?.some((x) => x.id === sel) ? sel : list.data?.[0]?.id;
  const det = useQuery({ queryKey: ['admin', 'semester', selected], queryFn: () => api.get(`/admin/semesters/${selected}`), enabled: !!selected });
  const inv = () => qc.invalidateQueries({ queryKey: ['admin'] });
  const fail = (e) => toast.error(e.message);

  const [creating, setCreating] = useState(false); const [range, setRange] = useState({ from: 1, to: 8 });
  const create = useMutation({ mutationFn: () => api.post('/admin/semesters', { deptId: +dept, from: +range.from, to: +range.to }), onSuccess: (r) => { toast.success(`${r.created} semester${r.created === 1 ? '' : 's'} created`); setCreating(false); inv(); }, onError: fail });
  const del = useMutation({ mutationFn: (id) => api.del(`/admin/semesters/${id}`), onSuccess: () => { toast.success('Semester removed'); setSel(null); inv(); }, onError: fail });

  const [grp, setGrp] = useState(null); // new elective group dialog
  const addGroup = useMutation({ mutationFn: () => api.post(`/admin/semesters/${selected}/groups`, { name: grp.name, pickCount: +grp.pick }), onSuccess: () => { toast.success('Elective group created'); setGrp(null); inv(); }, onError: fail });
  const patchGroup = useMutation({ mutationFn: ({ id, ...b }) => api.patch(`/admin/semesters/${selected}/groups/${id}`, b), onSuccess: inv, onError: fail });
  const delGroup = useMutation({ mutationFn: (id) => api.del(`/admin/semesters/${selected}/groups/${id}`), onSuccess: () => { toast.success('Group removed — its subjects are compulsory again'); inv(); }, onError: fail });

  const [link, setLink] = useState(null); // { subjectId, groupId, seats }
  const doLink = useMutation({ mutationFn: () => api.post(`/admin/semesters/${selected}/link`, { subjectId: +link.subjectId, groupId: link.groupId ? +link.groupId : null, maxSeats: link.groupId && link.seats ? +link.seats : null }),
    onSuccess: (r) => { toast.success(r.moved ? 'Subject moved into this semester' : 'Subject updated'); setLink(null); inv(); }, onError: fail });

  const d = det.data;
  const openLink = (groupId = '') => setLink({ subjectId: '', groupId: String(groupId), seats: '' });

  return (
    <>
      <PageHeader title="Semesters" description="Set up each department's semesters, link the subjects you created in the Subjects tab, and mark the semesters where students choose between subjects."
        actions={<><Select className="w-56" value={dept} onChange={(e) => { setDeptId(e.target.value); setSel(null); }} aria-label="Department">{(depts.data || []).map((x) => <option key={x.id} value={x.id}>{x.code} — {x.name}</option>)}</Select>
          <Button onClick={() => setCreating(true)}><Plus className="h-4 w-4" />Create semesters</Button></>} />

      {list.isLoading ? <Skeleton className="h-40" /> : !list.data?.length ? (
        <EmptyState icon={Layers} title="No semesters yet for this department" hint="Create semesters 1 to 8 in one go, then link subjects to each."><Button className="mt-3" onClick={() => setCreating(true)}><Plus className="h-4 w-4" />Create semesters</Button></EmptyState>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[260px_1fr]">
          <div className="grid grid-cols-2 gap-2 lg:grid-cols-1">
            {list.data.map((s) => (
              <button key={s.id} onClick={() => setSel(s.id)} className={cn('rounded-xl border p-3 text-left transition hover:bg-muted/50', s.id === selected && 'border-primary bg-primary/5 ring-1 ring-primary/30')}>
                <p className="font-semibold">Semester {s.semester}</p>
                <p className="mt-0.5 text-xs text-muted-foreground">{s.subjects} subject{s.subjects === 1 ? '' : 's'} · {s.core_credits} core credits</p>
                <div className="mt-1.5 flex flex-wrap gap-1">{s.groups > 0 && <Badge tone="accent">{s.groups} choice group{s.groups > 1 ? 's' : ''}</Badge>}{s.students > 0 && <Badge tone="neutral">{s.students} students</Badge>}</div>
              </button>
            ))}
          </div>

          {!d ? <Skeleton className="h-80" /> : (
            <div className="space-y-4">
              <Card>
                <CardHeader><div><CardTitle>{d.deptCode} · Semester {d.semester}</CardTitle><CardDescription>{d.students} student{d.students === 1 ? '' : 's'} currently in this semester.</CardDescription></div>
                  <div className="flex gap-2"><Button size="sm" onClick={() => openLink('')}><Link2 className="h-3.5 w-3.5" />Link subject</Button><Button size="sm" variant="outline" onClick={() => setGrp({ name: '', pick: 1 })}><ListChecks className="h-3.5 w-3.5" />New choice group</Button>
                    <Button size="sm" variant="ghost" aria-label="Remove semester" onClick={() => confirm(`Remove semester ${d.semester}? Only possible when it has no subjects or students.`) && del.mutate(d.id)}><Trash2 className="h-4 w-4 text-destructive" /></Button></div></CardHeader>
                <CardContent>
                  <p className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Compulsory subjects ({d.core.length})</p>
                  {d.core.length === 0 ? <p className="text-sm text-muted-foreground">No compulsory subject linked yet.</p> : (
                    <div className="overflow-hidden rounded-lg border"><table className="w-full text-sm"><tbody className="divide-y">
                      {d.core.map((x) => <tr key={x.id}><td className="whitespace-nowrap px-3 py-2 font-mono text-xs">{x.code}</td><td className="px-3 py-2">{x.name}</td><td className="px-3 py-2 text-xs text-muted-foreground">{ltp(x) && <span className="whitespace-nowrap" title="Lecture-Tutorial-Practical hours per week">{ltp(x)} h</span>}{x.professor ? ` · ${x.professor}` : ' · teacher per division'}</td><td className="px-3 py-2"><SyllabusLink url={x.syllabus_url} /></td><td className="tabular px-3 py-2 text-right">{x.credits} cr</td></tr>)}
                    </tbody></table></div>
                  )}
                </CardContent>
              </Card>

              {d.groups.map((g) => (
                <Card key={g.id}>
                  <CardHeader><div><CardTitle className="flex items-center gap-2">{g.name}<Badge tone="accent">choose {g.pick_count} of {g.options.length || '…'}</Badge></CardTitle>
                    <CardDescription>Each student picks {g.pick_count} subject{g.pick_count > 1 ? 's' : ''} from this group.</CardDescription></div>
                    <div className="flex items-center gap-3"><Switch checked={g.open} onChange={(v) => patchGroup.mutate({ id: g.id, open: v })} label={g.open ? 'Choosing open' : 'Choosing closed'} /><span className="text-xs text-muted-foreground">{g.open ? 'open' : 'closed'}</span>
                      <Button size="sm" variant="outline" onClick={() => setGrp({ id: g.id, name: g.name, pick: g.pick_count })}><Pencil className="h-3.5 w-3.5" />Edit</Button>
                      <Button size="sm" variant="outline" onClick={() => openLink(g.id)}><Plus className="h-3.5 w-3.5" />Add option</Button>
                      <Button size="sm" variant="ghost" aria-label="Delete group" onClick={() => confirm(`Delete “${g.name}”? Its subjects become compulsory again.`) && delGroup.mutate(g.id)}><Trash2 className="h-4 w-4 text-destructive" /></Button></div></CardHeader>
                  <CardContent>
                    {g.options.length === 0 ? <p className="text-sm text-muted-foreground">No options yet — add the subjects students can choose between.</p> : (
                      <div className="overflow-hidden rounded-lg border"><table className="w-full text-sm"><tbody className="divide-y">
                        {g.options.map((x) => <tr key={x.id}><td className="whitespace-nowrap px-3 py-2 font-mono text-xs">{x.code}</td><td className="px-3 py-2">{x.name}</td><td className="px-3 py-2 text-xs text-muted-foreground">{ltp(x) && <span className="whitespace-nowrap" title="Lecture-Tutorial-Practical hours per week">{ltp(x)} h</span>}{x.professor ? ` · ${x.professor}` : ''}</td><td className="px-3 py-2"><SyllabusLink url={x.syllabus_url} /></td><td className="tabular px-3 py-2 text-right">{x.credits} cr</td>
                          <td className="px-3 py-2 text-right"><Badge tone={x.max_seats != null && x.chosen >= x.max_seats ? 'danger' : 'neutral'}>{x.chosen}{x.max_seats != null ? ` / ${x.max_seats}` : ''} chose</Badge></td></tr>)}
                      </tbody></table></div>
                    )}
                  </CardContent>
                </Card>
              ))}
              {d.ungroupedElectives.length > 0 && <p className="rounded-lg bg-warning/10 px-3 py-2 text-xs text-warning">Electives without a choice group: {d.ungroupedElectives.map((x) => x.code).join(', ')} — students cannot choose them until they are added to a group.</p>}
            </div>
          )}
        </div>
      )}

      <Dialog open={creating} onClose={() => setCreating(false)} title="Create semesters" description="Existing semesters are left as they are." footer={<Button loading={create.isPending} onClick={() => create.mutate()}>Create</Button>}>
        <div className="grid grid-cols-2 gap-4"><Field label="From semester"><Input type="number" min={1} max={12} value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} /></Field><Field label="To semester"><Input type="number" min={1} max={12} value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} /></Field></div>
      </Dialog>

      <Dialog open={!!grp} onClose={() => setGrp(null)} title={grp?.id ? 'Edit choice group' : 'New choice group'} description="A set of subjects out of which each student chooses some — e.g. “Elective 2: choose 2 of these 6”." footer={<Button loading={addGroup.isPending || patchGroup.isPending} disabled={!grp || grp.name.trim().length < 2} onClick={() => (grp.id ? patchGroup.mutate({ id: grp.id, name: grp.name, pickCount: +grp.pick }, { onSuccess: () => { toast.success('Choice group updated'); setGrp(null); } }) : addGroup.mutate())}>{grp?.id ? 'Save' : 'Create'}</Button>}>
        {grp && <div className="grid gap-4 sm:grid-cols-2"><Field label="Name" className="sm:col-span-2"><Input value={grp.name} onChange={(e) => setGrp({ ...grp, name: e.target.value })} placeholder="Professional Elective I" /></Field>
          <Field label="Each student chooses" hint="how many subjects from this group (1 = a single choice, 2 = two subjects …)"><Input type="number" min={1} max={6} value={grp.pick} onChange={(e) => setGrp({ ...grp, pick: e.target.value })} /></Field></div>}
      </Dialog>

      <Dialog open={!!link} onClose={() => setLink(null)} title="Link a subject to this semester" description="Pick a subject from the Subjects tab. One from another semester is moved here (not possible once it has marks or attendance)."
        footer={<Button loading={doLink.isPending} disabled={!link?.subjectId} onClick={() => doLink.mutate()}>Link</Button>}>
        {link && d && (
          <div className="grid gap-4">
            <Field label="Subject"><Select value={link.subjectId} onChange={(e) => setLink({ ...link, subjectId: e.target.value })}><option value="">Select…</option>
              {[...d.core, ...d.groups.flatMap((g) => g.options), ...d.ungroupedElectives].map((x) => <option key={x.id} value={x.id}>{x.code} — {x.name} (this semester)</option>)}
              {d.available.map((x) => <option key={x.id} value={x.id}>{x.code} — {x.name} (now semester {x.semester})</option>)}</Select></Field>
            <Field label="As"><Select value={link.groupId} onChange={(e) => setLink({ ...link, groupId: e.target.value })}><option value="">Compulsory subject (whole class)</option>{d.groups.map((g) => <option key={g.id} value={g.id}>Choice in “{g.name}”</option>)}</Select></Field>
            {link.groupId && <Field label="Seats (optional)" hint="Leave empty for unlimited"><Input type="number" min={1} value={link.seats} onChange={(e) => setLink({ ...link, seats: e.target.value })} /></Field>}
          </div>
        )}
      </Dialog>
    </>
  );
}
