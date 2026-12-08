import { useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Eye, EyeOff, GraduationCap, Megaphone, ShieldCheck, Sparkles } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { useSite } from '@/context/ThemeContext';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/form';
import { ErrorBox } from '@/components/ui/misc';
import { roleHome, rolePath } from '@/components/layout/nav';

const DEMO = [['Admin', 'admin'], ['Professor', 'EMP1001'], ['Student', '24CSE0001'], ['Accountant', 'acc01'], ['Lab assistant', 'LAB1001']];

/** Split-screen sign-in. Everything on the left panel (logo, name, banner, headline, announcement) is admin-editable. */
export default function Login() {
  const { site } = useSite();
  const { login } = useAuth();
  const nav = useNavigate();
  const loc = useLocation();
  const [id, setId] = useState('');
  const [pw, setPw] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const b = site.branding;
  const l = site.login;

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true); setErr(null);
    try {
      const u = await login(id.trim(), pw);
      nav(u.mustChangePassword ? '/force-password' : loc.state?.from?.startsWith(`/${rolePath(u.role)}`) ? loc.state.from : roleHome(u.role), { replace: true });
    } catch (e2) { setErr(e2); } finally { setBusy(false); }
  };

  return (
    <div className="grid min-h-screen lg:grid-cols-[1.1fr_1fr]">
      <section className="relative hidden overflow-hidden bg-primary text-primary-foreground lg:flex lg:flex-col lg:justify-between lg:p-10"
        style={l.bannerUrl ? { backgroundImage: `linear-gradient(rgb(var(--primary) / .86), rgb(var(--primary) / .94)), url(${l.bannerUrl})`, backgroundSize: 'cover', backgroundPosition: 'center' } : undefined}>
        {!l.bannerUrl && <div aria-hidden className="absolute inset-0 opacity-30" style={{ background: 'radial-gradient(900px 500px at 10% 0%, rgb(var(--accent) / .55), transparent 60%), radial-gradient(700px 500px at 100% 100%, rgb(255 255 255 / .18), transparent 60%)' }} />}
        <div className="relative flex items-center gap-3">
          {b.logoUrl ? <img src={b.logoUrl} alt="" className="h-11 w-11 rounded-lg bg-white/90 object-contain p-1" /> : <div className="grid h-11 w-11 place-items-center rounded-lg bg-accent text-accent-foreground"><GraduationCap className="h-6 w-6" /></div>}
          <div><p className="text-lg font-semibold leading-tight">{b.collegeName}</p><p className="text-xs opacity-80">{b.tagline}</p></div>
        </div>
        <div className="relative max-w-lg space-y-5">
          <h1 className="text-4xl font-semibold leading-tight tracking-tight">{l.headline}</h1>
          <p className="text-base opacity-85">{l.subheadline}</p>
          {l.announcementEnabled && l.announcement && (
            <div className="flex gap-3 rounded-xl border border-white/20 bg-white/10 p-4 backdrop-blur">
              <Megaphone className="mt-0.5 h-4 w-4 shrink-0" /><p className="text-sm">{l.announcement}</p>
            </div>
          )}
        </div>
        <p className="relative flex items-center gap-2 text-xs opacity-75"><ShieldCheck className="h-3.5 w-3.5" /> Secured with role-based access & encrypted sessions</p>
      </section>

      <section className="flex items-center justify-center p-6 sm:p-10">
        <div className="w-full max-w-sm animate-fade-in space-y-6">
          <div className="lg:hidden flex items-center gap-2.5">
            {b.logoUrl ? <img src={b.logoUrl} alt="" className="h-9 w-9 rounded object-contain" /> : <div className="grid h-9 w-9 place-items-center rounded-lg bg-primary text-primary-foreground"><GraduationCap className="h-5 w-5" /></div>}
            <p className="font-semibold">{b.collegeName}</p>
          </div>
          <div>
            <h2 className="text-2xl font-semibold">Sign in</h2>
            <p className="mt-1 text-sm text-muted-foreground">{b.portalTitle}</p>
          </div>
          <form onSubmit={submit} className="space-y-4" noValidate>
            <Field label="Enrollment no. / Employee ID / Email">{(fid) => <Input id={fid} autoFocus autoComplete="username" value={id} onChange={(e) => setId(e.target.value)} placeholder="e.g. 24CSE0001" required />}</Field>
            <Field label="Password">
              {(fid) => (
                <div className="relative">
                  <Input id={fid} type={show ? 'text' : 'password'} autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} className="pr-10" required />
                  <button type="button" onClick={() => setShow((s) => !s)} className="absolute right-2.5 top-2.5 text-muted-foreground" aria-label={show ? 'Hide password' : 'Show password'}>{show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}</button>
                </div>
              )}
            </Field>
            <ErrorBox error={err} />
            <Button type="submit" className="w-full" size="lg" loading={busy} disabled={!id || !pw}>Sign in</Button>
          </form>
          <p className="text-xs text-muted-foreground">First time here? Use the one-time password issued by your administrator — you will be asked to set a new one.</p>
          {import.meta.env.DEV && (
            <div className="rounded-lg border border-dashed p-3">
              <p className="mb-2 flex items-center gap-1.5 text-xs font-medium"><Sparkles className="h-3.5 w-3.5 text-accent" /> Demo accounts <span className="font-normal text-muted-foreground">(password Demo@12345)</span></p>
              <div className="flex flex-wrap gap-1.5">
                {DEMO.map(([label, u]) => <button key={u} type="button" onClick={() => { setId(u); setPw('Demo@12345'); }} className="rounded-md border bg-card px-2 py-1 text-xs hover:bg-muted">{label}</button>)}
              </div>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
