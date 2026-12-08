import { useEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Eye, GraduationCap, ImageUp, LayoutPanelLeft, Megaphone, Palette, Puzzle, RotateCcw, Save, Type } from 'lucide-react';
import { api } from '@/lib/api';
import { useSite } from '@/context/ThemeContext';
import { useToast } from '@/components/ui/toast';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Field, Input, Select, Switch, Textarea } from '@/components/ui/form';
import { PageHeader } from '@/components/ui/misc';
import { Tabs } from '@/components/ui/tabs';
import { cn, readableOn, rgbTriplet } from '@/lib/utils';

const PRESETS = [
  ['Royal Blue', '#1d4ed8', '#f59e0b'], ['Emerald', '#0f766e', '#f97316'], ['Crimson', '#be123c', '#eab308'],
  ['Violet', '#6d28d9', '#14b8a6'], ['Slate', '#334155', '#38bdf8'], ['Forest', '#166534', '#fbbf24'],
];
const MODULE_LABELS = {
  admin: { analytics: 'Analytics dashboard', seating: 'Seating builder & exam halls', cabins: 'Cabin manager', excel: 'Bulk Excel import', timetable: 'Timetable generator', payroll: 'Faculty payroll' },
  professor: { attendance: 'Bulk attendance', marks: 'Marks entry', cabin: 'Cabin hours', duties: 'Exam duty seats', timetable: 'My timetable & availability', salary: 'My salary & payslips' },
  student: { profile: 'Digital ID profile', attendance: 'Attendance calculator', marks: 'Marksheet', seatCabin: 'Seat & cabin finder', fees: 'Fee portal', timetable: 'Timetable' },
  labAssistant: { salary: 'My salary & payslips' },
  accountant: { structures: 'Fee structures', collection: 'Counter collection', defaulters: 'Defaulter reports', receipts: 'Receipt verification', payroll: 'Faculty salaries' },
};

function AssetUpload({ kind, label, url, onUploaded, hint }) {
  const toast = useToast();
  const ref = useRef(null);
  const [busy, setBusy] = useState(false);
  const up = async (f) => {
    if (!f) return;
    setBusy(true);
    try { const r = await api.upload(`/admin/settings/asset/${kind}`, f); onUploaded(r); toast.success(`${label} updated`); }
    catch (e) { toast.error(e); } finally { setBusy(false); if (ref.current) ref.current.value = ''; }
  };
  return (
    <div className="flex items-center gap-3 rounded-lg border p-3">
      <div className="grid h-14 w-14 shrink-0 place-items-center overflow-hidden rounded-md border bg-muted">
        {url ? <img src={url} alt="" className="h-full w-full object-contain" /> : <ImageUp className="h-5 w-5 text-muted-foreground" />}
      </div>
      <div className="min-w-0 flex-1"><p className="text-sm font-medium">{label}</p><p className="text-xs text-muted-foreground">{hint}</p></div>
      <input ref={ref} type="file" hidden accept={kind === 'favicon' ? 'image/png,image/jpeg,image/webp,image/x-icon' : 'image/png,image/jpeg,image/webp'} onChange={(e) => up(e.target.files[0])} />
      <Button size="sm" variant="outline" loading={busy} onClick={() => ref.current?.click()}>Upload</Button>
    </div>
  );
}

/** Miniature, always-live sample of the portal using the draft theme. */
function Preview({ draft }) {
  const t = draft.theme; const b = draft.branding;
  const sidebar = { dark: 'rgb(15 20 34)', light: '#fff', brand: t.primary }[t.sidebarStyle];
  const sbText = t.sidebarStyle === 'light' ? '#334155' : t.sidebarStyle === 'brand' ? readableOn(t.primary) === '24 24 27' ? '#18181b' : '#fff' : '#cbd5e1';
  const vars = { '--primary': rgbTriplet(t.primary), '--primary-foreground': readableOn(t.primary), '--accent': rgbTriplet(t.accent), '--accent-foreground': readableOn(t.accent), '--radius': t.radius };
  return (
    <div style={vars} className="overflow-hidden rounded-xl border bg-background shadow-card" aria-label="Theme preview">
      <div className="flex h-72">
        <div className="flex w-32 shrink-0 flex-col gap-1.5 p-3" style={{ background: sidebar, color: sbText }}>
          <div className="mb-2 flex items-center gap-1.5">
            {b.logoUrl ? <img src={b.logoUrl} alt="" className="h-6 w-6 rounded object-contain" /> : <div className="grid h-6 w-6 place-items-center rounded bg-accent text-accent-foreground"><GraduationCap className="h-3.5 w-3.5" /></div>}
            <span className="truncate text-[11px] font-semibold">{b.shortName || 'CP'}</span>
          </div>
          {['Dashboard', 'Attendance', 'Marks', 'Fees'].map((n, i) => <div key={n} className={cn('rounded px-2 py-1 text-[10px]', i === 0 && 'bg-white/15 font-medium')} style={{ borderRadius: 'var(--radius)' }}>{n}</div>)}
        </div>
        <div className="flex-1 space-y-3 p-3">
          <div className="flex items-center justify-between"><p className="text-xs font-semibold">{b.collegeName}</p><span className="rounded-full bg-primary px-2 py-0.5 text-[9px] text-primary-foreground">Student</span></div>
          <div className="grid grid-cols-3 gap-2">
            {[['Attendance', '86%'], ['GPA', '8.4'], ['Dues', '₹0']].map(([k, v]) => <div key={k} className="border bg-card p-2" style={{ borderRadius: 'var(--radius)' }}><p className="text-[9px] text-muted-foreground">{k}</p><p className="text-sm font-semibold text-primary">{v}</p></div>)}
          </div>
          <div className="flex gap-2"><span className="bg-primary px-3 py-1 text-[10px] font-medium text-primary-foreground" style={{ borderRadius: 'var(--radius)' }}>Primary</span><span className="bg-accent px-3 py-1 text-[10px] font-medium text-accent-foreground" style={{ borderRadius: 'var(--radius)' }}>Accent</span><span className="border px-3 py-1 text-[10px]" style={{ borderRadius: 'var(--radius)' }}>Outline</span></div>
          <div className="space-y-1.5">{[70, 45, 85].map((w) => <div key={w} className="h-1.5 rounded-full bg-muted"><div className="h-full rounded-full bg-primary" style={{ width: `${w}%` }} /></div>)}</div>
        </div>
      </div>
    </div>
  );
}

export default function PortalCustomizer() {
  const { saved, setPreview, refetch } = useSite();
  const toast = useToast();
  const qc = useQueryClient();
  const [tab, setTab] = useState('branding');
  const [draft, setDraft] = useState(() => structuredClone(saved));
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);

  // keep uploads (which return fresh server settings) in sync without clobbering unsaved text edits
  useEffect(() => { setPreview(dirty ? draft : null); }, [draft, dirty, setPreview]);
  useEffect(() => () => setPreview(null), [setPreview]);

  const upd = (group, key) => (v) => setDraft((d) => ({ ...d, [group]: { ...d[group], [key]: v } }));
  const evt = (group, key) => (e) => upd(group, key)(e.target.value);
  const mod = (g, k) => (v) => setDraft((d) => ({ ...d, modules: { ...d.modules, [g]: { ...d.modules[g], [k]: v } } }));

  const save = useMutation({
    mutationFn: () => api.put('/admin/settings', { branding: draft.branding, theme: draft.theme, login: draft.login, layout: draft.layout, modules: draft.modules }),
    onSuccess: async (s) => { await refetch(); qc.setQueryData(['site-settings'], s); setPreview(null); setDraft(structuredClone(s)); toast.success('Portal updated', 'Changes are live for every user.'); },
    onError: (e) => toast.error(e.message, e.details?.map((d) => d.message).join(' · ')),
  });
  const onAsset = (group, key) => (r) => { setDraft((d) => ({ ...d, [group]: { ...d[group], [key]: r.url } })); refetch(); };

  return (
    <>
      <PageHeader title="Portal customizer" description="No-code white-labelling: every change previews instantly and goes live for all users when you save."
        actions={<>
          <Button variant="outline" disabled={!dirty} onClick={() => setDraft(structuredClone(saved))}><RotateCcw className="h-4 w-4" />Discard</Button>
          <Button onClick={() => save.mutate()} loading={save.isPending} disabled={!dirty}><Save className="h-4 w-4" />Save & publish</Button>
        </>} />
      <div className="grid gap-5 xl:grid-cols-[1fr_380px]">
        <div className="space-y-4">
          <Tabs value={tab} onChange={setTab} items={[
            { value: 'branding', label: 'Branding', icon: Type }, { value: 'colors', label: 'Colors & layout', icon: Palette },
            { value: 'login', label: 'Login page', icon: Megaphone }, { value: 'modules', label: 'Modules', icon: Puzzle },
          ]} />

          {tab === 'branding' && (
            <Card><CardHeader><div><CardTitle>Identity</CardTitle><CardDescription>Shown in the sidebar, login page, browser tab and emails</CardDescription></div></CardHeader>
              <CardContent className="grid gap-4 sm:grid-cols-2">
                <Field label="College name"><Input value={draft.branding.collegeName} onChange={evt('branding', 'collegeName')} maxLength={120} /></Field>
                <Field label="Short name" hint="Sidebar title (≤12 chars)"><Input value={draft.branding.shortName} onChange={evt('branding', 'shortName')} maxLength={12} /></Field>
                <Field label="Tagline"><Input value={draft.branding.tagline} onChange={evt('branding', 'tagline')} maxLength={160} /></Field>
                <Field label="Browser tab title"><Input value={draft.branding.portalTitle} onChange={evt('branding', 'portalTitle')} maxLength={60} /></Field>
                <div className="space-y-3 sm:col-span-2">
                  <AssetUpload kind="logo" label="Logo" url={draft.branding.logoUrl} hint="PNG / JPG / WebP, square works best" onUploaded={onAsset('branding', 'logoUrl')} />
                  <AssetUpload kind="favicon" label="Favicon" url={draft.branding.faviconUrl} hint="PNG / ICO, 64×64 or larger" onUploaded={onAsset('branding', 'faviconUrl')} />
                </div>
              </CardContent></Card>
          )}

          {tab === 'colors' && (
            <Card><CardHeader><div><CardTitle>Colors, shape & layout</CardTitle><CardDescription>Pick a preset or fine-tune</CardDescription></div></CardHeader>
              <CardContent className="space-y-5">
                <div className="flex flex-wrap gap-2">
                  {PRESETS.map(([n, p, a]) => (
                    <button key={n} onClick={() => setDraft((d) => ({ ...d, theme: { ...d.theme, primary: p, accent: a } }))} className="flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs hover:bg-muted">
                      <span className="flex"><i className="h-4 w-4 rounded-l-full" style={{ background: p }} /><i className="h-4 w-4 rounded-r-full" style={{ background: a }} /></span>{n}
                    </button>
                  ))}
                </div>
                <div className="grid gap-4 sm:grid-cols-2">
                  {[['primary', 'Primary color'], ['accent', 'Accent color']].map(([k, l]) => (
                    <Field key={k} label={l}>
                      <div className="flex gap-2"><input type="color" aria-label={l} value={draft.theme[k]} onChange={evt('theme', k)} className="h-9 w-12 cursor-pointer rounded-md border bg-card p-1" /><Input value={draft.theme[k]} onChange={evt('theme', k)} className="font-mono" maxLength={7} /></div>
                    </Field>
                  ))}
                  <Field label="Corner radius"><Select value={draft.theme.radius} onChange={evt('theme', 'radius')}>{[['0rem', 'Square'], ['0.25rem', 'Subtle'], ['0.5rem', 'Rounded'], ['0.75rem', 'Soft'], ['1rem', 'Pill-like']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></Field>
                  <Field label="Sidebar style"><Select value={draft.theme.sidebarStyle} onChange={evt('theme', 'sidebarStyle')}><option value="dark">Dark</option><option value="light">Light</option><option value="brand">Brand color</option></Select></Field>
                  <Field label="Table density"><Select value={draft.theme.density} onChange={evt('theme', 'density')}><option value="comfortable">Comfortable</option><option value="compact">Compact (high-density)</option></Select></Field>
                </div>
                <div className="space-y-3 border-t pt-4">
                  <div className="flex items-center justify-between"><div><p className="text-sm font-medium">Global search (Ctrl+K)</p><p className="text-xs text-muted-foreground">Show the search box in the top bar</p></div><Switch checked={draft.layout.showGlobalSearch} onChange={upd('layout', 'showGlobalSearch')} label="Global search" /></div>
                  <div className="flex items-center justify-between"><div><p className="text-sm font-medium">Start with collapsed sidebar</p><p className="text-xs text-muted-foreground">Default for users who have not chosen yet</p></div><Switch checked={draft.layout.sidebarCollapsedDefault} onChange={upd('layout', 'sidebarCollapsedDefault')} label="Collapsed sidebar" /></div>
                  <Field label="Footer text" hint="Shown at the bottom of every page"><Input value={draft.layout.footerText} onChange={evt('layout', 'footerText')} maxLength={200} /></Field>
                </div>
              </CardContent></Card>
          )}

          {tab === 'login' && (
            <Card><CardHeader><div><CardTitle>Login page</CardTitle><CardDescription>The first thing everyone sees</CardDescription></div></CardHeader>
              <CardContent className="space-y-4">
                <Field label="Headline"><Input value={draft.login.headline} onChange={evt('login', 'headline')} maxLength={80} /></Field>
                <Field label="Sub-headline"><Textarea value={draft.login.subheadline} onChange={evt('login', 'subheadline')} maxLength={200} /></Field>
                <AssetUpload kind="banner" label="Banner image" url={draft.login.bannerUrl} hint="Wide campus photo shown behind the brand panel" onUploaded={onAsset('login', 'bannerUrl')} />
                {draft.login.bannerUrl && <Button size="sm" variant="ghost" onClick={() => upd('login', 'bannerUrl')('')}>Remove banner</Button>}
                <div className="space-y-3 rounded-lg border p-3">
                  <div className="flex items-center justify-between"><div><p className="text-sm font-medium">Announcement banner</p><p className="text-xs text-muted-foreground">Plain text, shown on the login screen</p></div><Switch checked={draft.login.announcementEnabled} onChange={upd('login', 'announcementEnabled')} label="Announcement" /></div>
                  <Textarea value={draft.login.announcement} onChange={evt('login', 'announcement')} maxLength={300} placeholder="e.g. Semester 5 results will be released on Friday at 10 AM." />
                </div>
                <a href="/login" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-xs font-medium text-primary hover:underline"><Eye className="h-3.5 w-3.5" />Open live login page (save first)</a>
              </CardContent></Card>
          )}

          {tab === 'modules' && (
            <div className="grid gap-4 md:grid-cols-2">
              {Object.entries(MODULE_LABELS).map(([g, items]) => (
                <Card key={g}><CardHeader><CardTitle className="capitalize">{g} portal</CardTitle></CardHeader>
                  <CardContent className="space-y-3">
                    {Object.entries(items).map(([k, label]) => (
                      <div key={k} className="flex items-center justify-between gap-3"><span className="text-sm">{label}</span><Switch checked={draft.modules[g]?.[k] !== false} onChange={mod(g, k)} label={label} /></div>
                    ))}
                  </CardContent></Card>
              ))}
              <p className="text-xs text-muted-foreground md:col-span-2">Switching a module off hides it from the menu <b>and</b> blocks its API on the server.</p>
            </div>
          )}
        </div>

        <div className="space-y-3 xl:sticky xl:top-0 xl:self-start">
          <p className="flex items-center gap-2 text-xs font-medium text-muted-foreground"><LayoutPanelLeft className="h-3.5 w-3.5" />Live preview {dirty && <span className="rounded bg-warning/15 px-1.5 py-0.5 text-warning">unsaved</span>}</p>
          <Preview draft={draft} />
          <p className="text-xs text-muted-foreground">The whole admin interface you are looking at is also previewing these changes right now.</p>
        </div>
      </div>
    </>
  );
}
