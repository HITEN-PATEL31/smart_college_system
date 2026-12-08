import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, RotateCcw, Save, Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import { useToast } from '@/components/ui/toast';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, Input, Switch } from '@/components/ui/form';
import { Badge } from '@/components/ui/badge';
import { PageHeader, Skeleton } from '@/components/ui/misc';

const DEFAULT = {
  totalMarks: 150, structure: { mid: 30, university: 70, practical: 50 },
  scale: [{ grade: 'A+', min: 135, points: 10 }, { grade: 'A', min: 120, points: 9 }, { grade: 'A-', min: 105, points: 8 }, { grade: 'B+', min: 90, points: 7 }, { grade: 'B', min: 75, points: 6 }, { grade: 'B-', min: 60, points: 5 }, { grade: 'F', min: 0, points: 0 }],
  showUniversityMarks: false, showTotal: false,
};

/** Result structure and grade scale: Mid-Sem 30 + University (Final) 70 + Practical 50 = 150, and the grade bands. */
export default function Grading() {
  const toast = useToast(); const qc = useQueryClient();
  const settings = useQuery({ queryKey: ['admin', 'settings'], queryFn: () => api.get('/admin/settings') });
  const [g, setG] = useState(null);
  useEffect(() => { if (settings.data) setG(structuredClone({ ...DEFAULT, ...(settings.data.grading || {}) })); }, [settings.data]);
  const saved = settings.data ? { ...DEFAULT, ...(settings.data.grading || {}) } : null;
  const dirty = g && JSON.stringify(g) !== JSON.stringify(saved);
  const sum = g ? Number(g.structure.mid) + Number(g.structure.university) + Number(g.structure.practical) : 0;

  const bands = useMemo(() => {
    if (!g) return [];
    const s = [...g.scale].sort((a, b) => b.min - a.min);
    return s.map((b, i) => ({ ...b, to: i === 0 ? g.totalMarks : s[i - 1].min - 1 }));
  }, [g]);

  const save = useMutation({
    mutationFn: () => api.put('/admin/settings', { grading: { ...g, totalMarks: Number(g.totalMarks), structure: { mid: +g.structure.mid, university: +g.structure.university, practical: +g.structure.practical }, scale: g.scale.map((b) => ({ grade: String(b.grade).trim(), min: +b.min, points: +b.points })) } }),
    onSuccess: () => { toast.success('Grading saved', 'Students see the new grades immediately.'); qc.invalidateQueries({ queryKey: ['admin', 'settings'] }); qc.invalidateQueries({ queryKey: ['site-settings'] }); },
    onError: (e) => toast.error(e.message, e.details?.map((d) => d.message).join(' · ')),
  });
  if (!g) return <Skeleton className="h-96" />;
  const setScale = (i, k, v) => setG({ ...g, scale: g.scale.map((b, j) => (j === i ? { ...b, [k]: v } : b)) });
  const setStruct = (k, v) => { const structure = { ...g.structure, [k]: v }; setG({ ...g, structure, totalMarks: Number(structure.mid) + Number(structure.university) + Number(structure.practical) }); };

  return (
    <>
      <PageHeader title="Grading & result structure" description="Mid-Sem + University (Final) + Practical make up each subject's total. Students see their Mid-Sem marks and the final grade; practical marks only feed the grade."
        actions={<><Button variant="outline" onClick={() => setG(structuredClone(DEFAULT))}><RotateCcw className="h-4 w-4" />Standard 150</Button><Button variant="outline" disabled={!dirty} onClick={() => setG(structuredClone(saved))}>Discard</Button><Button loading={save.isPending} disabled={!dirty} onClick={() => save.mutate()}><Save className="h-4 w-4" />Save</Button></>} />
      <div className="grid gap-4 xl:grid-cols-[1fr_340px]">
        <div className="space-y-4">
          <Card>
            <CardHeader><div><CardTitle>Marks structure</CardTitle><CardDescription>The maximum of each part. The University exam and the Final exam are the same exam.</CardDescription></div><Badge tone="primary" className="text-sm">Total {sum}</Badge></CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-3">
              <Field label="Mid-Sem exam (max)"><Input type="number" min={0} value={g.structure.mid} onChange={(e) => setStruct('mid', e.target.value)} /></Field>
              <Field label="University (Final) exam (max)"><Input type="number" min={0} value={g.structure.university} onChange={(e) => setStruct('university', e.target.value)} /></Field>
              <Field label="Practical exam (max)" hint="Subjects without a practical are scaled up proportionally"><Input type="number" min={0} value={g.structure.practical} onChange={(e) => setStruct('practical', e.target.value)} /></Field>
            </CardContent>
          </Card>

          <Card>
            <CardHeader><div><CardTitle>Grade scale (out of {g.totalMarks})</CardTitle><CardDescription>A mark gets the highest grade whose minimum it reaches. Grade points feed the GPA.</CardDescription></div>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" onClick={() => setG({ ...g, scale: [['O+', 140, 10], ['A+', 120, 9], ['A', 100, 8], ['B+', 90, 7], ['B', 75, 6], ['C', 60, 5], ['F', 0, 0]].map(([grade, min, points]) => ({ grade, min, points })) })}>Preset: O+ / A+ / A… (marks)</Button>
                <Button size="sm" variant="outline" onClick={() => setG({ ...g, scale: [['A+', 90, 10], ['A', 80, 9], ['A-', 70, 8], ['B+', 60, 7], ['B', 50, 6], ['B-', 40, 5], ['F', 0, 0]].map(([grade, pct, points]) => ({ grade, min: Math.round((pct / 100) * Number(g.totalMarks)), points })) })}>Preset: percentage (A+ 90 %…)</Button>
                <Button size="sm" variant="outline" onClick={() => setG({ ...g, scale: [...g.scale, { grade: '', min: 0, points: 0 }] })}><Plus className="h-3.5 w-3.5" />Grade</Button></div></CardHeader>
            <CardContent className="space-y-2">
              <div className="grid grid-cols-[1fr_1fr_1fr_auto] gap-2 text-[11px] font-medium uppercase tracking-wide text-muted-foreground"><span>Grade</span><span>From (minimum marks)</span><span>Grade points</span><span /></div>
              {g.scale.map((b, i) => (
                <div key={i} className="grid grid-cols-[1fr_1fr_1fr_auto] items-center gap-2">
                  <Input value={b.grade} maxLength={4} onChange={(e) => setScale(i, 'grade', e.target.value)} aria-label="Grade" placeholder="A+" />
                  <Input type="number" min={0} value={b.min} onChange={(e) => setScale(i, 'min', e.target.value)} aria-label="Minimum marks" />
                  <Input type="number" min={0} max={10} step={0.5} value={b.points} onChange={(e) => setScale(i, 'points', e.target.value)} aria-label="Grade points" />
                  <Button size="icon" variant="ghost" aria-label="Remove grade" disabled={g.scale.length <= 2} onClick={() => setG({ ...g, scale: g.scale.filter((_, j) => j !== i) })}><Trash2 className="h-4 w-4 text-destructive" /></Button>
                </div>
              ))}
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle>What students see</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              <div className="flex items-center justify-between gap-3"><div><p className="text-sm font-medium">Mid-Sem marks</p><p className="text-xs text-muted-foreground">Always shown once released, e.g. 15 / 30</p></div><Badge tone="success">always</Badge></div>
              <div className="flex items-center justify-between gap-3"><div><p className="text-sm font-medium">University (Final) marks</p><p className="text-xs text-muted-foreground">e.g. 52 / 70, shown next to the grade</p></div><Switch checked={g.showUniversityMarks} onChange={(v) => setG({ ...g, showUniversityMarks: v })} label="Show university marks" /></div>
              <div className="flex items-center justify-between gap-3"><div><p className="text-sm font-medium">Total out of {g.totalMarks}</p><p className="text-xs text-muted-foreground">Off by default — with the total shown, the practical marks could be worked out by subtraction</p></div><Switch checked={g.showTotal} onChange={(v) => setG({ ...g, showTotal: v })} label="Show total" /></div>
              <div className="flex items-center justify-between gap-3"><div><p className="text-sm font-medium">Practical marks</p><p className="text-xs text-muted-foreground">Used only to calculate the grade; visible to teachers, the class teacher and admins</p></div><Badge>hidden from students</Badge></div>
            </CardContent>
          </Card>
        </div>

        <Card className="self-start"><CardHeader><CardTitle>Preview</CardTitle><CardDescription>How the bands read to students</CardDescription></CardHeader>
          <CardContent><ul className="divide-y text-sm">{bands.map((b) => <li key={`${b.grade}-${b.min}`} className="flex items-center justify-between py-1.5"><span className="font-semibold">{b.grade || '—'}</span><span className="tabular text-muted-foreground">{b.min >= b.to ? b.min : `${b.min}–${b.to}`}</span><span className="text-xs text-muted-foreground">{b.points} pts</span></li>)}</ul>
            <p className="mt-3 text-xs text-muted-foreground">Example: Mid-Sem 24/{g.structure.mid} + University 56/{g.structure.university} + Practical 40/{g.structure.practical} = {Math.round(24 / 30 * g.structure.mid + 56 / 70 * g.structure.university + 40 / 50 * g.structure.practical)} → <b>{bands.find((b) => Math.round(24 / 30 * g.structure.mid + 56 / 70 * g.structure.university + 40 / 50 * g.structure.practical) >= b.min)?.grade ?? '—'}</b></p></CardContent></Card>
      </div>
    </>
  );
}
