import type { UserDto } from '@dataguard/contracts';
import { useState } from 'react';
import { api } from '../api/client';
import { useAction } from '../api/hooks';
import { useSession } from '../auth/session';
import { DatabaseArt } from '../components/DatabaseArt';
import { Logo } from '../components/icons';
import { ThemeButton } from '../components/Shell';
import { ErrorNote } from '../components/ui';

const demoEnabled = document.querySelector('meta[name="dg-demo-mode"]')?.getAttribute('content') === 'true';

export function Login() {
  const { signIn } = useSession();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const { pending, error, run } = useAction();
  const enter = async (path: string, body?: unknown) => signIn((await api.post<{ user: UserDto }>(path, body)).user);
  return (
    <main className="login">
      <section className="hero" aria-label="About DataGuard">
        <Logo />
        <div>
          <h2>Find the orders that did not arrive intact</h2>
          <p>
            DataGuard compares each batch in the reference database with the copy downstream, and records missing, duplicated and
            mismatched orders with the evidence behind them.
          </p>
        </div>
        <DatabaseArt />
      </section>
      <div className="login-form">
        <ThemeButton />
        <h1>Sign in</h1>
        <p className="muted">Use your DataGuard account.</p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void run('login', () => enter('/auth/login', { email, password }));
          }}
        >
          <label className="field">
            <span>Email</span>
            <input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
          <label className="field">
            <span>Password</span>
            <input
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
          {error && <ErrorNote error={error} />}
          <button className="btn primary" disabled={pending !== null}>
            {pending === 'login' ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
        {demoEnabled && (
          <button type="button" className="btn" disabled={pending !== null} onClick={() => void run('demo', () => enter('/auth/demo'))}>
            View the read-only demo
          </button>
        )}
      </div>
    </main>
  );
}
