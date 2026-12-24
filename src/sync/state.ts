import type { BaseEntry, RemoteFile } from './planner';

export interface SyncState {
  version: 1;
  skey: string;
  head?: { rev: string; state: string };
  mirror: Record<string, RemoteFile>;
  base: Record<string, BaseEntry>;
  localCache: Record<string, { mtime: number; size: number; hash: string }>;
  tooLarge: Record<string, string>;
}

export function emptyState(skey: string): SyncState {
  return { version: 1, skey, mirror: {}, base: {}, localCache: {}, tooLarge: {} };
}
