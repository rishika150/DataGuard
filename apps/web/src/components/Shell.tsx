import { useEffect } from 'react';
import { Link, NavigationType, NavLink, Outlet, useLocation, useNavigationType } from 'react-router-dom';
import { useSession } from '../auth/session';
import { useTheme } from '../theme';
import { useWorkspace } from '../workspace';
import { label, num, utc } from './format';
import { Icon, type IconName, Logo } from './icons';

const LINKS: [string, string, IconName][] = [
  ['/', 'Overview', 'overview'],
  ['/sources', 'Sources', 'database'],
  ['/runs', 'Runs', 'runs'],
  ['/incidents', 'Incidents', 'alert'],
  ['/audit', 'Audit', 'history'],
];

export const ThemeButton = () => {
  const [theme, toggle] = useTheme();
  const text = `Use ${theme === 'dark' ? 'light' : 'dark'} theme`;
  return (
    <button type="button" className="round" aria-label={text} title={text} onClick={toggle}>
      <Icon name="theme" />
    </button>
  );
};

export function Shell() {
  const { user, signOut, can } = useSession();
  const { dashboard } = useWorkspace();
  const { pathname } = useLocation();
  const kind = useNavigationType();
  useEffect(() => {
    if (kind !== NavigationType.Pop) scrollTo(0, 0);
  }, [pathname, kind]);
  const active = dashboard.data?.incidents.active ?? 0;
  const worker = dashboard.data?.worker;
  const links = can('ADMIN') ? [...LINKS, ['/settings', 'Settings', 'settings'] as const] : LINKS;
  return (
    <>
      <a className="skip" href="#main">
        Skip to content
      </a>
      <header className="top">
        <div className="bar">
          <Link className="home" to="/" aria-label="DataGuard home">
            <Logo />
          </Link>
          <nav aria-label="Main">
            {links.map(([to, text, icon]) => (
              <NavLink key={to} to={to} end={to === '/'} aria-describedby={to === '/incidents' && active ? 'active-count' : undefined}>
                <Icon name={icon} />
                {text}
                {to === '/incidents' && active > 0 && (
                  <span className="count" aria-hidden="true">
                    {num(active)}
                  </span>
                )}
              </NavLink>
            ))}
          </nav>
          <span id="active-count" hidden>
            {num(active)} active
          </span>
          <div className="tools">
            <ThemeButton />
            <span className="avatar" title={user ? `${user.email}, ${label(user.role)}` : undefined} aria-hidden="true">
              {user?.role.slice(0, 2)}
            </span>
            <button type="button" className="round" aria-label="Sign out" title="Sign out" onClick={() => void signOut()}>
              <Icon name="signOut" />
            </button>
          </div>
        </div>
      </header>
      <main id="main" tabIndex={-1}>
        <Outlet />
      </main>
      <footer className="foot">
        <p>
          Signed in as <span data-testid="account-email">{user?.email}</span> · <span>{user && label(user.role)}</span>
        </p>
        {worker && (
          <p>
            Worker {label(worker.status).toLowerCase()}
            {worker.lastSeenAt && `, last seen ${utc(worker.lastSeenAt)}`}
          </p>
        )}
      </footer>
    </>
  );
}
