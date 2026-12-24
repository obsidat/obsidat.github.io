import type { App } from 'obsidian';
import { sha256Hex, utf8 } from './bytes';
import { emptyState, type SyncState } from './state';

export class StateStore {
  constructor(private readonly app: App, private readonly dir: string) {}

  async load(skey: string): Promise<SyncState> {
    try {
      const state: unknown = JSON.parse(await this.app.vault.adapter.read(`${this.dir}/sync-state.json`));
      if (state && typeof state === 'object' && 'version' in state && state.version === 1 &&
          'skey' in state && state.skey === skey && 'mirror' in state && state.mirror &&
          'base' in state && state.base && 'localCache' in state && state.localCache &&
          'tooLarge' in state && state.tooLarge) return state as SyncState;
    } catch { /* Missing or invalid state starts a fresh snapshot. */ }
    return emptyState(skey);
  }

  async save(state: SyncState): Promise<void> {
    await this.app.vault.adapter.write(`${this.dir}/sync-state.json`, JSON.stringify(state));
  }

  async clear(): Promise<void> {
    const adapter = this.app.vault.adapter;
    if (await adapter.exists(`${this.dir}/sync-state.json`)) await adapter.remove(`${this.dir}/sync-state.json`);
    if (await adapter.exists(`${this.dir}/base`)) await adapter.rmdir(`${this.dir}/base`, true);
  }
}

// Merge bases are stored as plaintext locally, including for encrypted vaults.
export class BaseCache {
  constructor(private readonly app: App, private readonly dir: string) {}

  async get(rkey: string, expectedHash: string): Promise<string | null> {
    try {
      const content = await this.app.vault.adapter.read(`${this.dir}/base/${rkey}`);
      return await sha256Hex(utf8(content)) === expectedHash ? content : null;
    } catch { return null; }
  }

  async set(rkey: string, content: string): Promise<void> {
    const adapter = this.app.vault.adapter;
    if (!await adapter.exists(`${this.dir}/base`)) {
      try { await adapter.mkdir(`${this.dir}/base`); }
      catch (error) { if (!await adapter.exists(`${this.dir}/base`)) throw error; }
    }
    await adapter.write(`${this.dir}/base/${rkey}`, content);
  }

  async delete(rkey: string): Promise<void> {
    const path = `${this.dir}/base/${rkey}`;
    if (await this.app.vault.adapter.exists(path)) await this.app.vault.adapter.remove(path);
  }
}
