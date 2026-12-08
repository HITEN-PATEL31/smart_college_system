import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Crown, History, Pencil, Users } from 'lucide-react';
import { api } from '@/lib/api';
import { useToast } from '@/components/ui/toast';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select, Switch, Textarea } from '@/components/ui/form';
import { DataTable } from '@/components/ui/data-table';
import { Badge } from '@/components/ui/badge';
import { Skeleton, Stat } from '@/components/ui/misc';
import { fmtDate, fmtDateTime, money } from '@/lib/utils';
import { basicForExperience, computeStructure, SENIORITY_TONE } from '@/lib/payroll';

const FIELDS = [['basic', 'Basic (₹)'], ['hra', 'HRA (₹)'], ['da', 'DA (₹)'], ['otherAllowance', 'Other allowance (₹)'], ['pfPercent', 'PF (% of basic)'], ['taxPercent', 'Tax (% of gross)'], ['otherDeduction', 'Other deduction (₹)']];

export const SeniorityBadge = ({ seniority, years }) => <Badge tone={SENIORITY_TONE[seniority]}>{seniority}{years != null ? ` · ${years} yr${years === 1 ? '' : 's'}` : ''}</Badge>;

export function RankBadge({ rank }) { return rank ? <Badge tone={rank.isHead ? 'accent' : 'primary'}>{rank.isHead && <Crown className="h-3 w-3" />}{rank.name}</Badge> : <Badge>no rank</Badge>; }

function EditDialog({ id, onClose }) {
  const toast = useToast(); const qc = useQueryClient();
  const d = useQuery({ queryKey: ['pay', 'staff', id], queryFn: () => api.get(`/payroll/staff/${id}`) });
  const ranks = useQuery({ queryKey: ['pay', 'ranks'], queryFn: () => api.get('/payroll/ranks') });
  const [f, setF] = useState(null); const [reason, setReason] = useState(''); const [rankId, setRankId] = useState(null); const [scale, setScale] = useState(false);
  const data = d.data;
  if (data && !f) { setF(data.structure ? Object.fromEntries(FIELDS.map(([k]) => [k, data.structure[k]])) : { basic: 0, hra: 0, da: 0, otherAllowance: 0, pfPercent: 12, taxPercent: 0, otherDeduction: 0 }); setRankId(data.rank?.id ?? ''); }
  const version = data?.structure?.version ?? 0;
  const calc = f ? computeStructure(f) : null;
  const inv = () => { qc.invalidateQueries({ queryKey: ['pay'] }); };
  const err = (e) => toast.error(e.message, e.code === 'STALE_VERSION' ? 'Close and reopen to see the latest.' : e.details?.map((x) => x.message).join(' · '));

  const save = useMutation({
    mutationFn: async () => {
      const rankChanged = String(rankId || '') !== String(data.rank?.id ?? '');
      let v = version;
      if (rankChanged) { const r = await api.put(`/payroll/staff/${id}/rank`, { rankId: rankId ? +rankId : null, applyScale: scale && !!rankId, reason: reason || undefined, expectedVersion: v }); if (r.structure) return r; }
      return api.put(`/payroll/staff/${id}/structure`, { ...Object.fromEntries(FIELDS.map(([k]) => [k, +f[k] || 0])), reason, expectedVersion: v });
    },
    onSuccess: () => { toast.success('Salary updated'); inv(); onClose(); }, onError: err,
  });
  const scaleOn = scale && rankId;
  const pickedRank = (ranks.data || []).find((r) => String(r.id) === String(rankId));
  const [jd, setJd] = useState(''); const [jdWhy, setJdWhy] = useState('');
  const saveJd = useMutation({ mutationFn: () => api.put(`/payroll/staff/${id}/joining-date`, { joiningDate: jd, reason: jdWhy }), onSuccess: (r) => { toast.success(`Joining date updated — ${r.yearsOfService} years of service`); inv(); onClose(); }, onError: err });
  const noChange = data && f && !scaleOn && FIELDS.every(([k]) => Number(f[k]) === Number(data.structure?.[k] ?? (k === 'pfPercent' ? 12 : 0))) && String(rankId || '') === String(data.rank?.id ?? '');

  return (
    <Dialog open onClose={onClose} title={data ? `Salary — ${data.fullName}` : 'Salary'} className="max-w-2xl" description={data && `${data.deptCode} · ${data.loginId}`}
      footer={<><Button variant="outline" onClick={onClose}>Cancel</Button><Button loading={save.isPending} disabled={!f || reason.trim().length < 5 || noChange || (calc && calc.net < 0)} onClick={() => save.mutate()}>Save changes</Button></>}>
      {!f ? <Skeleton className="h-64" /> : (<div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted/50 px-3 py-2 text-sm">
          <span>Joined <b>{fmtDate(data.joiningDate)}</b> · <b>{data.yearsOfService}</b> year{data.yearsOfService === 1 ? '' : 's'} of service</span><SeniorityBadge seniority={data.seniority} />
        </div>
        <div className="grid gap-4 sm:grid-cols-[1fr_auto] sm:items-end">
          <Field label="Rank / role"><Select value={rankId} onChange={(e) => setRankId(e.target.value)}><option value="">No rank</option>{(ranks.data || []).filter((r) => r.staff_type === data.staffType && (r.active || r.id === data.rank?.id)).map((r) => <option key={r.id} value={r.id}>{r.name} (level {r.level})</option>)}</Select></Field>
          <label className="flex items-center gap-2 text-xs"><Switch checked={scale} onChange={setScale} label="Apply pay scale" />Reset pay to this rank's scale</label>
        </div>
        {scaleOn ? <p className="rounded-md bg-accent/15 px-3 py-2 text-xs">Basic, HRA and DA will be reset to the {pickedRank?.name} scale for <b>{data.yearsOfService} years of service</b>: about <b>{money(pickedRank ? basicForExperience(pickedRank, data.yearsOfService) : 0)}</b> basic (entry {money(pickedRank?.base_salary)} + {pickedRank?.increment_percent}% for each completed year). Other allowance, PF, tax and deduction settings are kept.</p> : (
          <div className="grid gap-4 sm:grid-cols-2">{FIELDS.map(([k, l]) => <Field key={k} label={l}><Input type="number" min={0} step={k.endsWith('Percent') ? 0.5 : 100} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></Field>)}</div>)}
        {!scaleOn && calc && <div className="grid grid-cols-2 gap-3 rounded-lg bg-muted/50 p-3 text-sm sm:grid-cols-4"><div><p className="text-[11px] text-muted-foreground">Gross</p><p className="tabular font-semibold">{money(calc.gross)}</p></div><div><p className="text-[11px] text-muted-foreground">PF</p><p className="tabular">{money(calc.pf)}</p></div><div><p className="text-[11px] text-muted-foreground">Tax</p><p className="tabular">{money(calc.tax)}</p></div><div><p className="text-[11px] text-muted-foreground">Net / month</p><p className={`tabular font-semibold ${calc.net < 0 ? 'text-destructive' : 'text-primary'}`}>{money(calc.net)}</p></div></div>}
        <Field label="Reason for this change (required, kept in the history)"><Textarea value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Annual increment 2026 / Promoted to Senior Professor" /></Field>
        <details className="rounded-lg border px-3 py-2 text-xs"><summary className="cursor-pointer font-medium">Correct the joining date</summary>
          <div className="mt-2 grid gap-3 sm:grid-cols-[170px_1fr_auto] sm:items-end"><Field label="Date"><Input type="date" value={jd} max={new Date().toISOString().slice(0, 10)} onChange={(e) => setJd(e.target.value)} /></Field><Field label="Reason"><Input value={jdWhy} onChange={(e) => setJdWhy(e.target.value)} placeholder="e.g. per appointment letter" /></Field><Button size="sm" variant="outline" loading={saveJd.isPending} disabled={!jd || jdWhy.trim().length < 5} onClick={() => saveJd.mutate()}>Update</Button></div>
          <p className="mt-1 text-muted-foreground">Changes seniority and who qualifies for the next yearly increment. It does not change the salary by itself.</p></details>
        {data.revisions.length > 0 && <div><p className="mb-1.5 flex items-center gap-1.5 text-xs font-medium"><History className="h-3.5 w-3.5" />History</p><ul className="max-h-40 space-y-1 overflow-y-auto rounded-lg border p-2 text-xs scroll-thin">{data.revisions.map((v) => <li key={v.id} className="flex flex-wrap justify-between gap-2"><span>{v.reason}</span><span className="text-muted-foreground">{v.changed_by || 'system'} · {fmtDateTime(v.created_at)}</span></li>)}</ul></div>}
      </div>)}
    </Dialog>
  );
}

/** All professors with rank and salary. `editable` shows the adjust button (admin only — the server enforces it). */
export function StaffSalaries({ editable }) {
  const [rankId, setRankId] = useState(''); const [type, setType] = useState(''); const [edit, setEdit] = useState(null);
  const ranks = useQuery({ queryKey: ['pay', 'ranks'], queryFn: () => api.get('/payroll/ranks') });
  const q = useQuery({ queryKey: ['pay', 'staff', rankId, type], queryFn: () => api.get('/payroll/staff', { rankId, type }) });
  const cols = useMemo(() => [
    { header: 'Staff', accessorKey: 'fullName', cell: ({ row: { original: s } }) => <div><p className="font-medium">{s.fullName}</p><p className="font-mono text-[11px] text-muted-foreground">{s.loginId} · {s.staffType === 'lab' ? 'Lab assistant' : 'Faculty'}</p></div> },
    { header: 'Dept', accessorKey: 'deptCode', cell: ({ getValue }) => <Badge tone="primary">{getValue()}</Badge> },
    { header: 'Rank', id: 'rank', accessorFn: (s) => s.rank?.level ?? 0, cell: ({ row: { original: s } }) => <RankBadge rank={s.rank} /> },
    { header: 'Joined', id: 'years', accessorFn: (s) => s.yearsOfService, cell: ({ row: { original: s } }) => <div><p className="text-xs text-muted-foreground">{fmtDate(s.joiningDate)}</p><SeniorityBadge seniority={s.seniority} years={s.yearsOfService} /></div> },
    { header: 'Basic', id: 'basic', accessorFn: (s) => s.structure?.basic ?? 0, cell: ({ getValue }) => <span className="tabular">{money(getValue())}</span> },
    { header: 'Gross', id: 'gross', accessorFn: (s) => s.structure?.gross ?? 0, cell: ({ getValue }) => <span className="tabular">{money(getValue())}</span> },
    { header: 'Net / month', id: 'net', accessorFn: (s) => s.structure?.net ?? 0, cell: ({ row: { original: s } }) => s.structure ? <span className="tabular font-semibold">{money(s.structure.net)}</span> : <Badge tone="warning">not set</Badge> },
    ...(editable ? [{ id: 'a', header: '', enableSorting: false, meta: { className: 'text-right' }, cell: ({ row: { original: s } }) => <Button size="sm" variant="soft" onClick={() => setEdit(s.id)}><Pencil className="h-3.5 w-3.5" />Adjust</Button> }] : []),
  ], [editable]);
  const t = q.data?.totals;
  return (<div className="space-y-4">
    <div className="grid gap-4 sm:grid-cols-3"><Stat label="Staff on payroll" value={t?.staff ?? '—'} icon={Users} hint={t ? `${t.faculty} faculty · ${t.lab} lab assistants${t.withoutStructure ? ` · ${t.withoutStructure} without salary` : ''}` : undefined} tone={t?.withoutStructure ? 'warning' : 'primary'} /><Stat label="Monthly gross" value={money(t?.monthlyGross)} /><Stat label="Monthly net payable" value={money(t?.monthlyNet)} tone="accent" /></div>
    <DataTable columns={cols} data={q.data?.staff} loading={q.isLoading} pageSize={12} searchPlaceholder="Find professor…" onRowClick={editable ? (s) => setEdit(s.id) : undefined}
      toolbar={<div className="flex flex-wrap gap-2"><Select className="w-44" value={type} onChange={(e) => { setType(e.target.value); setRankId(''); }} aria-label="Staff type"><option value="">All staff</option><option value="faculty">Faculty (teaching)</option><option value="lab">Lab assistants</option></Select><Select className="w-56" value={rankId} onChange={(e) => setRankId(e.target.value)} aria-label="Filter by rank"><option value="">All ranks</option>{(ranks.data || []).filter((r) => !type || r.staff_type === type).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</Select></div>} />
    {!editable && <p className="text-xs text-muted-foreground">Read-only for the accounts office. Only the administrator can change salaries.</p>}
    {edit && <EditDialog id={edit} onClose={() => setEdit(null)} />}
  </div>);
}
