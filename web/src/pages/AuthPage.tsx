import { useState, type FormEvent } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { Notice } from '../components/ui';
import { messageOf } from '../lib/api';
import { useSession } from '../lib/session';

export function AuthPage({ mode }: { mode: 'login' | 'signup' }) {
  const { user, login, signup } = useSession();
  const navigate = useNavigate();
  const from = (useLocation().state as { from?: string } | null)?.from ?? '/match/demo';
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const isSignup = mode === 'signup';
  if (user && !busy) return <Navigate to={from} replace />;

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const get = (k: string) => String(f.get(k) ?? '');
    setBusy(true); setError(null);
    try {
      await (isSignup ? signup(get('email'), get('password'), get('name')) : login(get('email'), get('password')));
      navigate(from, { replace: true });
    } catch (err) { setError(messageOf(err)); setBusy(false); }
  };
  return (
    <div className="mx-auto max-w-md px-4 py-10 lg:py-16">
      <h1 className="font-board text-5xl leading-none font-extrabold">{isSignup ? 'Sign up' : 'Log in'}</h1>
      <p className="mt-2 text-muted">{isSignup ? 'You need an account to predict overs and chat. Watching is free for everyone.' : 'Welcome back. Your points are where you left them.'}</p>
      <form onSubmit={submit} className="mt-6 space-y-4 rounded-lg bg-white p-5">
        {error && <Notice tone="error">{error}</Notice>}
        {isSignup && <div><label htmlFor="name" className="mb-1 block font-semibold">Name</label><input id="name" name="name" className="field" required maxLength={40} autoComplete="nickname" aria-describedby="name-hint" /><p id="name-hint" className="mt-1 text-sm text-muted">Shown in chat and on the leaderboard.</p></div>}
        <div><label htmlFor="email" className="mb-1 block font-semibold">Email</label><input id="email" name="email" type="email" className="field" required autoComplete="email" /></div>
        <div><label htmlFor="password" className="mb-1 block font-semibold">Password</label><input id="password" name="password" type="password" className="field" required minLength={isSignup ? 6 : undefined} autoComplete={isSignup ? 'new-password' : 'current-password'} />{isSignup && <p className="mt-1 text-sm text-muted">At least 6 characters.</p>}</div>
        <button className="btn-primary w-full" disabled={busy}>{busy ? 'One moment…' : isSignup ? 'Sign up' : 'Log in'}</button>
      </form>
      <p className="mt-4">{isSignup ? 'Already have an account?' : 'New here?'} <Link className="font-semibold underline" to={isSignup ? '/login' : '/signup'} state={{ from }}>{isSignup ? 'Log in' : 'Sign up'}</Link></p>
    </div>
  );
}
