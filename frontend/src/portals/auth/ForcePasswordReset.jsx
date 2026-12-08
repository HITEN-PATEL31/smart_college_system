import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Check, KeyRound, X } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { useSite } from '@/context/ThemeContext';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/form';
import { Card } from '@/components/ui/card';
import { ErrorBox } from '@/components/ui/misc';
import { roleHome } from '@/components/layout/nav';
import { cn } from '@/lib/utils';

export const RULES = [
  ['At least 8 characters', (p) => p.length >= 8],
  ['Upper & lower case letters', (p) => /[a-z]/.test(p) && /[A-Z]/.test(p)],
  ['A number', (p) => /\d/.test(p)],
  ['A symbol (e.g. @ # $ !)', (p) => /[^\w\s]/.test(p)],
];

/** Shown after first login with a one-time password — nothing else in the app is reachable until this succeeds. */
export default function ForcePasswordReset() {
  const { user, changePassword, logout } = useAuth();
  const { site } = useSite();
  const nav = useNavigate();
  const [cur, setCur] = useState('');
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const checks = useMemo(() => RULES.map(([label, fn]) => [label, fn(pw)]), [pw]);
  const valid = checks.every(([, ok]) => ok) && pw === pw2 && cur && pw !== cur;

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true); setErr(null);
    try { const u = await changePassword(cur, pw); nav(roleHome(u.role), { replace: true }); }
    catch (e2) { setErr(e2); } finally { setBusy(false); }
  };

  return (
    <div className="grid min-h-screen place-items-center bg-muted/40 p-4">
      <Card className="w-full max-w-md animate-fade-in p-6 sm:p-8">
        <div className="mb-5 flex items-center gap-3">
          <div className="grid h-11 w-11 place-items-center rounded-xl bg-primary/10 text-primary"><KeyRound className="h-5 w-5" /></div>
          <div><h1 className="text-lg font-semibold">Set a new password</h1><p className="text-xs text-muted-foreground">{site.branding.collegeName}</p></div>
        </div>
        <p className="mb-5 rounded-lg bg-warning/10 px-3 py-2 text-xs text-warning">Hi {user?.fullName?.split(' ')[0]}, you signed in with a one-time password. Choose your own password to continue.</p>
        <form onSubmit={submit} className="space-y-4">
          <Field label="One-time password">{(id) => <Input id={id} type="password" autoComplete="current-password" value={cur} onChange={(e) => setCur(e.target.value)} autoFocus />}</Field>
          <Field label="New password">{(id) => <Input id={id} type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} />}</Field>
          <ul className="grid grid-cols-2 gap-x-3 gap-y-1">
            {checks.map(([label, ok]) => (
              <li key={label} className={cn('flex items-center gap-1.5 text-xs', ok ? 'text-success' : 'text-muted-foreground')}>
                {ok ? <Check className="h-3.5 w-3.5" /> : <X className="h-3.5 w-3.5" />}{label}
              </li>
            ))}
          </ul>
          <Field label="Confirm new password" error={pw2 && pw !== pw2 ? 'Passwords do not match' : undefined}>{(id) => <Input id={id} type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} />}</Field>
          <ErrorBox error={err} />
          <Button type="submit" className="w-full" loading={busy} disabled={!valid}>Save & continue</Button>
          <button type="button" onClick={logout} className="w-full text-center text-xs text-muted-foreground hover:text-foreground">Sign out</button>
        </form>
      </Card>
    </div>
  );
}
