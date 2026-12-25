const PATHS = {
  overview: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  database: 'M3 6a9 3.5 0 1 0 18 0a9 3.5 0 1 0 -18 0v12a9 3.5 0 0 0 18 0V6M3 12a9 3.5 0 0 0 18 0',
  runs: 'M3 6h3m4 0h11M3 12h3m4 0h11M3 18h3m4 0h11',
  alert: 'M12 3L2 20h20zM12 9v4m0 3v.2',
  history: 'M3 11a9 9 0 1 1 2 7M3 5v6h6m3-4v6l4 2',
  chevron: 'M9 6l6 6-6 6',
  arrow: 'M3 12h18m-6-6 6 6-6 6',
  theme: 'M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1M7 12a5 5 0 1 0 10 0 5 5 0 1 0-10 0',
  settings: 'M3 7h11m4 0h3M3 17h3m4 0h11M14 7a2 2 0 1 0 4 0 2 2 0 1 0-4 0M6 17a2 2 0 1 0 4 0 2 2 0 1 0-4 0',
  signOut: 'M10 4H4v16h6M9 12h12m-5-5 5 5-5 5',
} as const;
export type IconName = keyof typeof PATHS;

export const Icon = ({ name }: { name: IconName }) => (
  <svg className="icon" width="17" height="17" viewBox="0 0 24 24" aria-hidden="true">
    <path d={PATHS[name]} />
  </svg>
);

export const Logo = () => (
  <span className="logo">
    <svg width="32" height="34" viewBox="0 0 32 34" aria-hidden="true">
      <path d="M16 1 30 7v10Q29 26 16 33 3 26 2 17V7Z" fill="#6950eb" />
      <path d="M2 7 16 1 30 7 16 14Z" fill="#cfc6ff" />
      <path d="M16 14 30 7v10Q29 26 16 33Z" fill="#4931b1" />
      <path d="m9 16 7 4 7-4v4l-7 4-7-4Z" fill="#fff" />
    </svg>
    DataGuard
  </span>
);
