import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Save } from 'lucide-react';
import { api } from '@/lib/api';
import { useToast } from '@/components/ui/toast';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Select } from '@/components/ui/form';
import { Badge } from '@/components/ui/badge';
import { EmptyState, Skeleton } from '@/components/ui/misc';

/**
 * Who teaches what — the ONLY place subjects are tied to professors.
 * Rows are subjects, columns are divisions, each cell picks that division's professor for that subject.
 */
export function TeachingAssignments({ cls }) {
  const toast = useToast(); const qc = useQueryClient();
  const q = useQuery({ queryKey: ['tt', 'assignments', cls.deptId, cls.semester], queryFn: () => api.get('/timetable/assignments', { deptId: cls.deptId, semester: cls.semester }) });
  const [pick, setPick] = useState({}); // `${subjectId}|${divisionId}` -> professorId | ''
  useEffect(() => setPick({}), [cls.deptId, cls.semester]);
  const cur = (s, t) => (`${s.id}|${t.divisionId}` in pick ? pick[`${s.id}|${t.divisionId}`] : t.professorId || '');
  const changed = useMemo(() => (q.data?.subjects || []).flatMap((s) => s.teachers
    .filter((t) => `${s.id}|${t.divisionId}` in pick && (pick[`${s.id}|${t.divisionId}`] || null) !== (t.professorId || null))
    .map((t) => ({ subjectId: s.id, divisionId: t.divisionId, professorId: pick[`${s.id}|${t.divisionId}`] || null }))), [pick, q.data]);
  const setMentor = useMutation({
    mutationFn: ({ divisionId, professorId }) => api.put(`/timetable/divisions/${divisionId}/mentor`, { professorId: professorId || null }),
    onSuccess: () => { toast.success('Class teacher updated'); qc.invalidateQueries({ queryKey: ['tt'] }); },
    onError: (e) => toast.error(e.message),
  });
  const save = useMutation({
    mutationFn: () => api.put('/timetable/assignments', { deptId: cls.deptId, semester: cls.semester, assignments: changed }),
    onSuccess: (r) => { toast.success('Teaching assignments saved', r.changed ? `${r.changed} cell(s) changed — their lectures were removed from the timetable. Generate the timetable again.` : undefined); setPick({}); qc.invalidateQueries({ queryKey: ['tt'] }); },
    onError: (e) => toast.error(e.message, e.details?.map((d) => d.message).join(' · ')),
  });
  if (q.isLoading) return <Skeleton className="h-72" />;
  const { divisions, subjects, professors } = q.data;
  if (!divisions.length) return <EmptyState title="No divisions in this class yet" hint="Create divisions (A, B, C…) in Timetable Setup first." />;
  const unassigned = subjects.filter((s) => s.weekly > 0).reduce((n, s) => n + s.teachers.filter((t) => !cur(s, t)).length, 0);
  const setRow = (s, v) => setPick((p) => ({ ...p, ...Object.fromEntries(s.teachers.map((t) => [`${s.id}|${t.divisionId}`, v])) }));

  return (
    <Card>
      <CardHeader><div><CardTitle>Who teaches what — {cls.deptCode} · Semester {cls.semester}</CardTitle><CardDescription>Subjects and professors are separate lists; here you connect them, per division. A professor can teach different divisions of the same subject, and one professor can teach several subjects.</CardDescription></div>
        <Button onClick={() => save.mutate()} loading={save.isPending} disabled={!changed.length}><Save className="h-4 w-4" />Save{changed.length ? ` (${changed.length})` : ''}</Button></CardHeader>
      <CardContent className="space-y-3">
        {divisions.some((d) => !d.mentorId) && <p className="flex items-center gap-2 rounded-md bg-warning/10 px-3 py-2 text-xs text-warning"><AlertTriangle className="h-4 w-4" />Some divisions have no class teacher — subject teachers cannot request student details until one is assigned.</p>}
        {unassigned > 0 && <p className="flex items-center gap-2 rounded-md bg-warning/10 px-3 py-2 text-xs text-warning"><AlertTriangle className="h-4 w-4" />{unassigned} subject/division cell(s) have no teacher — no lectures can be scheduled for them.</p>}
        <div className="scroll-thin overflow-x-auto rounded-lg border">
          <table className="w-full min-w-[640px] text-sm">
            <thead className="bg-muted/60 text-xs uppercase tracking-wide text-muted-foreground"><tr><th className="px-3 py-2 text-left font-medium">Subject</th>{divisions.map((d) => <th key={d.id} className="px-3 py-2 text-left font-medium">Division {d.name} <span className="font-normal normal-case">({d.students})</span></th>)}<th className="px-3 py-2 text-left font-medium">All divisions</th></tr></thead>
            <tbody className="divide-y">
              <tr className="bg-primary/5">
                <td className="px-3 py-2"><p className="font-medium">Class teacher (mentor)</p><p className="text-[11px] text-muted-foreground">Only they see the division's full student details</p></td>
                {divisions.map((d) => (
                  <td key={d.id} className="px-2 py-2"><Select className="h-8 min-w-[170px] text-xs" value={d.mentorId || ''} aria-label={`Class teacher of division ${d.name}`} onChange={(e) => setMentor.mutate({ divisionId: d.id, professorId: e.target.value })}>
                    <option value="">— none —</option>
                    <optgroup label={`${cls.deptCode} faculty`}>{professors.filter((p) => p.sameDept).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</optgroup>
                    {professors.some((p) => !p.sameDept) && <optgroup label="Other departments">{professors.filter((p) => !p.sameDept).map((p) => <option key={p.id} value={p.id}>{p.name} ({p.deptCode})</option>)}</optgroup>}
                  </Select></td>
                ))}
                <td />
              </tr>
              {subjects.map((s) => (
                <tr key={s.id}>
                  <td className="px-3 py-2"><p className="font-medium">{s.name}</p><p className="font-mono text-[11px] text-muted-foreground">{s.code} · {s.weekly}/wk {s.weekly === 0 && <Badge>not timetabled</Badge>}</p></td>
                  {s.teachers.map((t) => (
                    <td key={t.divisionId} className="px-2 py-2">
                      <Select className={`h-8 min-w-[170px] text-xs ${`${s.id}|${t.divisionId}` in pick ? 'border-primary ring-1 ring-primary/40' : ''}`} value={cur(s, t)} aria-label={`${s.name}, division ${divisions.find((d) => d.id === t.divisionId).name}`}
                        onChange={(e) => setPick({ ...pick, [`${s.id}|${t.divisionId}`]: e.target.value })}>
                        <option value="">— not assigned —</option>
                        <optgroup label={`${cls.deptCode} faculty`}>{professors.filter((p) => p.sameDept).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</optgroup>
                        {professors.some((p) => !p.sameDept) && <optgroup label="Other departments">{professors.filter((p) => !p.sameDept).map((p) => <option key={p.id} value={p.id}>{p.name} ({p.deptCode})</option>)}</optgroup>}
                      </Select>
                    </td>
                  ))}
                  <td className="px-2 py-2"><Select className="h-8 min-w-[150px] text-xs" value="" aria-label={`Set one teacher for every division of ${s.name}`} onChange={(e) => e.target.value && setRow(s, e.target.value)}><option value="">Same for all…</option>{professors.filter((p) => p.sameDept).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></td>
                </tr>))}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-muted-foreground">Changing a teacher removes that division's lectures of the subject from the timetable (they were booked for the old teacher) — use <b>Generate preview</b> afterwards. Attendance, marks and the student cabin finder follow these assignments automatically.</p>
      </CardContent>
    </Card>
  );
}
