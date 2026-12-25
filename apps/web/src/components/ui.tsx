import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { RequestError } from '../api/client';
import type { Loaded } from '../api/hooks';
import { label } from './format';
import { Icon, type IconName } from './icons';

const TONE: Record<string, string> = {
  PASS: 'good', HEALTHY: 'good', RESOLVED: 'good', EXECUTED: 'good', ACTIVE: 'good', ENABLED: 'good', COMPLETED: 'neutral',
  WARN: 'warn', INCONCLUSIVE: 'warn', MEDIUM: 'warn', ACKNOWLEDGED: 'warn', STALE: 'warn',
  FAIL: 'bad', FAILED: 'bad', HIGH: 'bad', OPEN: 'bad', UNHEALTHY: 'bad', REJECTED: 'bad',
  ERROR: 'critical', CRITICAL: 'critical',
  RUNNING: 'info', QUEUED: 'info', PROPOSED: 'info', APPROVED: 'info',
};
/** Always carries text, so meaning never depends on colour alone. */
export const Badge = ({ value, children }: { value: string; children?: ReactNode }) => (
  <span className={`badge ${TONE[value] ?? 'neutral'}`}>{children ?? label(value)}</span>
);
export const DemoTag = ({ show, children = 'Demo' }: { show: boolean; children?: string }) =>
  show ? (
    <span className="tag" title="Synthetic fixture data">
      {children}
    </span>
  ) : null;

export const ErrorNote = ({ error, retry }: { error: RequestError; retry?: () => void }) => (
  <div className="message bad" role="alert">
    <p>{error.message}</p>
    {error.requestId && <p className="small">Request ID {error.requestId}</p>}
    {retry && (
      <button type="button" className="btn" onClick={retry}>
        Try again
      </button>
    )}
  </div>
);

export const Skeleton = () => (
  <div className="skeleton" role="status" aria-label="Loading">
    <i />
    <i />
    <i />
  </div>
);

export function Load<T>({ from, children }: { from: Loaded<T>; children: (data: T) => ReactNode }) {
  if (from.data) {
    return (
      <>
        {from.error && <ErrorNote error={from.error} retry={from.reload} />}
        {children(from.data)}
      </>
    );
  }
  if (from.error) return <ErrorNote error={from.error} retry={from.reload} />;
  return <Skeleton />;
}

export const Empty = ({ children }: { children: ReactNode }) => <p className="empty">{children}</p>;

export const Panel = ({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) => (
  <section className="panel" aria-label={title}>
    <header className="panel-head">
      <h2>{title}</h2>
      {aside}
    </header>
    {children}
  </section>
);

export const PageHead = ({ title, badges, children }: { title: ReactNode; badges?: ReactNode; children?: ReactNode }) => (
  <div className="page-head">
    <div className="title">
      <h1>{title}</h1>
      {badges}
    </div>
    {children && <div className="stamp">{children}</div>}
  </div>
);

export interface Stat {
  icon: IconName;
  label: string;
  value: string;
  note: string;
  tone?: 'bad' | 'warn' | 'good';
  testId?: string;
}
export const Stats = ({ items, title }: { items: Stat[]; title: string }) => (
  <section className="panel stats" aria-label={title}>
    {items.map((s) => (
      <div key={s.label}>
        <p className="stat-label">
          <Icon name={s.icon} />
          {s.label}
        </p>
        <p className={`stat-value ${s.tone ?? ''}`} data-testid={s.testId}>
          {s.value}
        </p>
        <p className="small">{s.note}</p>
      </div>
    ))}
  </section>
);

export const Table = ({ head, children, caption, className = '' }: { head: string[]; children: ReactNode; caption: string; className?: string }) => (
  <div className="table-wrap" tabIndex={0} role="region" aria-label={caption}>
    <table className={className}>
      <thead>
        <tr>
          {head.map((h, i) => (
            <th key={h || i} scope="col">
              {h || <span className="sr">Open</span>}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>{children}</tbody>
    </table>
  </div>
);

export function Pager({ page, pageSize, total, onPage }: { page: number; pageSize: number; total: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  return (
    <nav className="pager" aria-label="Pagination">
      <span>
        {total.toLocaleString('en-US')} total, page {page} of {pages}
      </span>
      <button type="button" className="btn" disabled={page <= 1} onClick={() => onPage(page - 1)}>
        Previous
      </button>
      <button type="button" className="btn" disabled={page >= pages} onClick={() => onPage(page + 1)}>
        Next
      </button>
    </nav>
  );
}

export function Select<T extends string>(props: { label: string; value: T | ''; options: readonly T[]; onChange: (v: T | '') => void }) {
  return (
    <label className="field inline">
      <span>{props.label}</span>
      <select value={props.value} onChange={(e) => props.onChange(e.target.value as T | '')}>
        <option value="">All</option>
        {props.options.map((o) => (
          <option key={o} value={o}>
            {label(o)}
          </option>
        ))}
      </select>
    </label>
  );
}

export const Facts = ({ items }: { items: [string, ReactNode][] }) => (
  <dl className="facts">
    {items.map(([k, v]) => (
      <div key={k}>
        <dt>{k}</dt>
        <dd>{v}</dd>
      </div>
    ))}
  </dl>
);

export const MoreLink = ({ to, children }: { to: string; children: ReactNode }) => (
  <Link className="more" to={to}>
    {children} <span aria-hidden="true">→</span>
  </Link>
);

/** A compact incident line: severity, what was found, and where it leads. */
export const IncidentRow = (props: { to: string; severity: string; title: string; detail: string; children?: ReactNode }) => (
  <li>
    <Link className="row" to={props.to}>
      <Badge value={props.severity} />
      <span className="row-text">
        <strong>{props.title}</strong>
        <small>{props.detail}</small>
      </span>
      {props.children && <span className="row-meta">{props.children}</span>}
      <Icon name="chevron" />
    </Link>
  </li>
);
