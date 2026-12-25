import { useEffect, useState } from 'react';
import { NavLink, Outlet } from 'react-router-dom';
import { useSession } from '../auth/session';
import { label } from './format';

type Theme = 'light' | 'dark';
const systemTheme = (): Theme => (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');

export function Shell() {
  const { user, signOut, can } = useSession();
  const [theme, setTheme] = useState<Theme>(() => (localStorage.getItem('dg-theme') as Theme | null) ?? systemTheme());
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('dg-theme', theme);
  }, [theme]);
  const links = [
    ['/', 'Overview'],
    ['/sources', 'Sources'],
    ['/runs', 'Runs'],
    ['/incidents', 'Incidents'],
    ['/audit', 'Audit'],
    ...(can('ADMIN') ? [['/settings', 'Settings']] : []),
  ] as [string, string][];
  return (
    <div className="shell">
      <a className="skip" href="#main">
        Skip to content
      </a>
      <aside>
        <p className="brand">DataGuard</p>
        <nav aria-label="Main">
          {links.map(([to, text]) => (
            <NavLink key={to} to={to} end={to === '/'}>
              {text}
            </NavLink>
          ))}
        </nav>
        <div className="account">
          <p>
            <span data-testid="account-email">{user?.email}</span>
            <span className="muted small">{user && label(user.role)}</span>
          </p>
          <button type="button" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>
            {theme === 'dark' ? 'Light theme' : 'Dark theme'}
          </button>
          <button type="button" onClick={() => void signOut()}>
            Sign out
          </button>
        </div>
      </aside>
      <main id="main" tabIndex={-1}>
        <Outlet />
      </main>
    </div>
  );
}
