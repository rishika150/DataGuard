import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import type { SourceKind } from '@dataguard/contracts';
import { CONFIG, type Config, type SourceRef } from '../common/config';
import { MongoAdapter } from './mongo.adapter';
import { PostgresAdapter } from './postgres.adapter';
import type { SourceAdapter } from './types';

/** Kinds this build can actually connect to, and the only environment key each may use. */
const CONNECTORS: Partial<Record<SourceKind, { ref: SourceRef; create: (url: string, c: Config) => SourceAdapter }>> = {
  POSTGRES: { ref: 'SOURCE_POSTGRES_URL', create: (url, c) => new PostgresAdapter(url, timeouts(c)) },
  MONGODB: { ref: 'SOURCE_MONGODB_URL', create: (url, c) => new MongoAdapter(url, timeouts(c)) },
};
const timeouts = (c: Config) => ({ connectTimeoutMs: c.CONNECT_TIMEOUT_MS, queryTimeoutMs: c.QUERY_TIMEOUT_MS });

@Injectable()
export class AdapterRegistry implements OnModuleDestroy {
  private readonly adapters = new Map<SourceKind, SourceAdapter>();

  constructor(@Inject(CONFIG) private readonly config: Config) {}

  isImplemented(kind: SourceKind): boolean {
    return CONNECTORS[kind] !== undefined;
  }

  /** Returns null when no connection is configured. Connections open lazily on first use. */
  get(kind: SourceKind, configRef: string): SourceAdapter | null {
    const connector = CONNECTORS[kind];
    if (!connector || connector.ref !== configRef) return null;
    const url = this.config[connector.ref];
    if (!url) return null;
    let adapter = this.adapters.get(kind);
    if (!adapter) {
      adapter = connector.create(url, this.config);
      this.adapters.set(kind, adapter);
    }
    return adapter;
  }

  async onModuleDestroy() {
    await Promise.allSettled([...this.adapters.values()].map((a) => a.close()));
  }
}
