import { useCallback, useEffect, useRef, useState } from 'react';
import { api, RequestError } from './client';

export interface Loaded<T> {
  data: T | null;
  error: RequestError | null;
  loading: boolean;
  reload: () => void;
}
const asError = (e: unknown) => (e instanceof RequestError ? e : new RequestError(0, 'UNKNOWN', 'Something went wrong.', null));

/**
 * Loads a resource and optionally polls it. Data belongs to the path that produced it, so changing the path
 * never shows the previous resource. A null path loads nothing. A failed poll keeps the last data and reports the
 * error next to it.
 */
export function useApi<T>(path: string | null, pollMs?: (data: T) => number | null): Loaded<T> {
  const [state, setState] = useState<{ path: string | null; data: T | null; error: RequestError | null }>({ path, data: null, error: null });
  const [version, setVersion] = useState(0);
  const poll = useRef(pollMs);
  useEffect(() => {
    poll.current = pollMs;
  });
  useEffect(() => {
    if (path === null) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      let delay: number | null | undefined;
      try {
        const data = await api.get<T>(path);
        if (!active) return;
        setState({ path, data, error: null });
        delay = poll.current?.(data);
      } catch (e) {
        if (!active) return;
        setState((s) => ({ path, data: s.path === path ? s.data : null, error: asError(e) }));
        delay = poll.current ? 5000 : null;
      }
      if (delay) timer = setTimeout(() => void load(), delay);
    };
    void load();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [path, version]);
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  const current = state.path === path ? state : { data: null, error: null };
  return { data: current.data, error: current.error, loading: path !== null && !current.data && !current.error, reload };
}

/** Runs one mutation at a time and exposes its pending and error state. */
export function useAction() {
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<RequestError | null>(null);
  const run = async (name: string, work: () => Promise<unknown>) => {
    if (pending) return;
    setPending(name);
    setError(null);
    try {
      await work();
    } catch (e) {
      setError(asError(e));
    } finally {
      setPending(null);
    }
  };
  return { pending, error, run };
}
