import type { UserDto } from '@dataguard/contracts';
import { useState } from 'react';
import { api } from '../api/client';
import { useAction } from '../api/hooks';
import { useSession } from '../auth/session';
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
      <h1>DataGuard</h1>
      <p className="muted">Sign in to review data reliability runs and incidents.</p>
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
        <button className="primary" disabled={pending !== null}>
          {pending === 'login' ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
      {demoEnabled && (
        <button type="button" disabled={pending !== null} onClick={() => void run('demo', () => enter('/auth/demo'))}>
          View the read-only demo
        </button>
      )}
    </main>
  );
}
