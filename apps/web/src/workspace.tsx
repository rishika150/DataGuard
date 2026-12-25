import type { DashboardDto, DatasetDto, Page, SourceDto } from '@dataguard/contracts';
import { createContext, type ReactNode, useContext, useMemo } from 'react';
import { type Loaded, useApi } from './api/hooks';
import { label } from './components/format';
import type { SideNames } from './lib/findings';

export interface Side extends SideNames {
  /** Business name without the engine, such as "Order system". */
  systems: { reference: string; downstream: string };
}
interface Workspace {
  dashboard: Loaded<DashboardDto>;
  datasetName: (id: string, code: string) => string;
  sides: (datasetId: string) => Side;
  roleOf: (sourceId: string) => 'Reference' | 'Downstream' | 'Not used';
}
const Context = createContext<Workspace | null>(null);

const system = (s: SourceDto | undefined, fallback: string) => s?.displayName.replace(/ \([^)]*\)$/, '') ?? fallback;
const live = (d: DashboardDto) => d.recentRuns.some((r) => r.state === 'QUEUED' || r.state === 'RUNNING');

/** The dashboard and dataset names, loaded once and shared by the navigation and every page. */
export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const dashboard = useApi<DashboardDto>('/dashboard', (d) => (live(d) ? 1500 : 10_000));
  const datasets = useApi<Page<DatasetDto>>('/datasets?pageSize=100');
  const value = useMemo<Workspace>(() => {
    const byId = new Map(datasets.data?.items.map((d) => [d.id, d]));
    const sources = new Map(dashboard.data?.sources.map((s) => [s.id, s]));
    return {
      dashboard,
      datasetName: (id, code) => byId.get(id)?.displayName ?? label(code.replaceAll('-', '_')),
      sides: (id) => {
        const d = byId.get(id);
        const [reference, downstream] = [sources.get(d?.referenceSourceId ?? ''), sources.get(d?.downstreamSourceId ?? '')];
        return {
          reference: reference ? label(reference.kind) : 'Reference',
          downstream: downstream ? label(downstream.kind) : 'Downstream',
          systems: { reference: system(reference, 'Reference'), downstream: system(downstream, 'Downstream') },
        };
      },
      roleOf: (id) => {
        const all = [...byId.values()];
        if (all.some((d) => d.referenceSourceId === id)) return 'Reference';
        return all.some((d) => d.downstreamSourceId === id) ? 'Downstream' : 'Not used';
      },
    };
  }, [dashboard, datasets.data]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useWorkspace(): Workspace {
  const w = useContext(Context);
  if (!w) throw new Error('WorkspaceProvider is missing');
  return w;
}
