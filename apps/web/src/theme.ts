import { useState } from 'react';

type Theme = 'light' | 'dark';
const KEY = 'dg-theme';

function apply(theme: Theme) {
  document.documentElement.dataset.theme = theme;
}
function initial(): Theme {
  const saved = localStorage.getItem(KEY);
  if (saved === 'light' || saved === 'dark') return saved;
  return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}
/** Runs before the first render, so no page appears in the wrong theme. */
export const applyInitialTheme = () => apply(initial());

export function useTheme(): [Theme, () => void] {
  const [theme, setTheme] = useState(initial);
  const toggle = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    localStorage.setItem(KEY, next);
    apply(next);
    setTheme(next);
  };
  return [theme, toggle];
}
