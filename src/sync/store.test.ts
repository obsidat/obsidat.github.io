import { describe, expect, it, vi } from 'vitest';
import type { App } from 'obsidian';
import { sha256Hex, utf8 } from './bytes';
import { emptyState } from './state';
import { BaseCache, StateStore } from './store';

function storage() {
  const data = new Map<string, string>();
  const dirs = new Set<string>();
  const adapter = {
    read: vi.fn(async (path: string) => { if (!data.has(path)) throw new Error('missing'); return data.get(path)!; }),
    write: vi.fn(async (path: string, value: string) => { data.set(path, value); }),
    exists: vi.fn(async (path: string) => data.has(path) || dirs.has(path)),
    mkdir: vi.fn(async (path: string) => { dirs.add(path); }),
    remove: vi.fn(async (path: string) => { data.delete(path); }),
    rmdir: vi.fn(async (path: string) => { dirs.delete(path); for (const key of data.keys()) if (key.startsWith(`${path}/`)) data.delete(key); }),
  };
  const app = { vault: { adapter } } as unknown as App;
  return { data, dirs, adapter, store: new StateStore(app, 'plugin'), cache: new BaseCache(app, 'plugin') };
}

describe('sync persistence', () => {
  it('loads only matching version and vault and clears state and bases', async () => {
    const { data, dirs, store, cache } = storage();
    expect(await store.load('a')).toEqual(emptyState('a'));
    const state = emptyState('a');
    state.base['note.md'] = { rkey: 'key', hash: 'hash' };
    await store.save(state);
    expect(await store.load('a')).toEqual(state);
    expect(await store.load('b')).toEqual(emptyState('b'));
    data.set('plugin/sync-state.json', '{invalid');
    expect(await store.load('a')).toEqual(emptyState('a'));
    await store.save(state);
    await cache.set('key', 'base');
    await store.clear();
    expect(data.size).toBe(0);
    expect(dirs.size).toBe(0);
  });

  it('returns base text only when its hash matches', async () => {
    const { cache } = storage();
    const hash = await sha256Hex(utf8('base'));
    expect(await cache.get('key', hash)).toBeNull();
    await cache.set('key', 'base');
    expect(await cache.get('key', hash)).toBe('base');
    expect(await cache.get('key', 'wrong')).toBeNull();
    await cache.delete('key');
    expect(await cache.get('key', hash)).toBeNull();
  });
});
