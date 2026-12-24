import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { App } from 'obsidian';
import type { RemoteVault } from '../remote';
import { createCodec } from './codec';
import { sha256Hex, utf8 } from './bytes';
import { emptyState, type SyncState } from './state';
import type { BaseCache, StateStore } from './store';
import { SyncEngine, type SyncProgress, type SyncSettings } from './engine';
import { io } from '../lexicons/index.js';

vi.mock('obsidian', () => {
  class TFile {
    path: string;
    stat: { mtime: number; size: number };
    constructor(path: string, text: string) { this.path = path; this.stat = { mtime: 1, size: utf8(text).length }; }
  }
  return { TFile, Notice: class {} };
});
import { TFile } from 'obsidian';

const collection = io.github.obsidat.sync.file.$type;
const cid = (value: string) => ({ toString: () => value });

beforeEach(() => {
  vi.stubGlobal('window', globalThis);
  vi.stubGlobal('document', { hidden: false, addEventListener: vi.fn(), removeEventListener: vi.fn() });
});

async function setup(options: { state?: SyncState; local?: Record<string, string>; pull?: unknown; remoteCid?: string | null; maxMB?: number } = {}) {
  const codec = createCodec(null);
  const state = options.state ?? emptyState('vault');
  const content = new Map(Object.entries(options.local ?? {}));
  const files = new Map<string, TFile>();
  for (const [path, text] of content) files.set(path, new (TFile as unknown as new (path: string, text: string) => TFile)(path, text));
  const vault = {
    getFiles: () => [...files.values()],
    getAbstractFileByPath: (path: string) => files.get(path) ?? null,
    readBinary: vi.fn(async (file: TFile) => utf8(content.get(file.path)!).buffer),
    on: vi.fn(() => ({})), offref: vi.fn(),
    createBinary: vi.fn(), modifyBinary: vi.fn(), createFolder: vi.fn(), process: vi.fn(),
  };
  const app = { vault, fileManager: { trashFile: vi.fn() } } as unknown as App;
  const settings: SyncSettings = { vault: { skey: 'vault' }, autoSync: true, pollIntervalSec: 300, excludedFolders: [], maxFileSizeMB: options.maxMB ?? 50, deviceId: 'device', deviceName: 'desktop' };
  const remote = {
    pull: vi.fn(async () => options.pull ?? { type: 'empty' }),
    toRemoteFile: vi.fn(async (rkey: string, recordCid: string, record: { path: string; invalid?: boolean; size?: number }) => {
      if (record.invalid) throw new Error('invalid remote file');
      return { rkey, cid: recordCid, blobCid: 'blob', path: record.path, hash: await sha256Hex(utf8('old')), size: record.size ?? 3, mtime: 1 };
    }),
    getFileCid: vi.fn(async () => options.remoteCid ?? null), deleteFile: vi.fn(), uploadBlob: vi.fn(), putFile: vi.fn(),
  } as unknown as RemoteVault;
  const store = { load: vi.fn(async () => state), save: vi.fn(async () => {}), clear: vi.fn() } as unknown as StateStore;
  const cache = { get: vi.fn(), set: vi.fn(), delete: vi.fn() } as unknown as BaseCache;
  const statuses: string[] = [];
  const progress: SyncProgress[] = [];
  const engine = new SyncEngine({ app, codec, getRemote: async () => remote, getSettings: () => settings, store, baseCache: cache, onStatus: (s, _detail, p) => { statuses.push(s); if (p) progress.push(p); }, confirm: async () => true });
  engine.start();
  return { engine, state, remote, vault, app, store, statuses, progress, files, content, codec };
}

async function cycle(env: { engine: SyncEngine; statuses: string[]; store: StateStore }) {
  env.engine.requestSync('manual');
  await vi.waitFor(() => expect(env.statuses.some(status => status === 'idle' || status === 'error')).toBe(true));
  await vi.waitFor(() => expect(env.store.save).toHaveBeenCalled());
  env.engine.stop();
}

describe('sync progress', () => {
  it('counts every file up to the total, including failed ones', async () => {
    const env = await setup({ local: { 'a.md': 'a', 'b.md': 'b', 'c.md': 'c' } });
    vi.mocked(env.remote.uploadBlob).mockRejectedValueOnce(new Error('upload failed'));
    await cycle(env);
    const syncing = env.progress.filter(p => p.phase === 'Syncing');
    expect(env.progress.some(p => p.phase === 'Scanning' && p.total === 3)).toBe(true);
    expect(syncing[0]).toEqual({ phase: 'Syncing', done: 0, total: 3 });
    expect(syncing.at(-1)).toEqual({ phase: 'Syncing', done: 3, total: 3 });
    expect(env.statuses.at(-1)).toBe('idle');
  });

  it('reports no progress when nothing changed', async () => {
    const env = await setup();
    await cycle(env);
    expect(env.progress).toEqual([]);
  });
});

describe('sync engine safety', () => {
  it.each(['snapshot', 'changes'])('does not commit any %s when a later record is invalid', async type => {
    const state = emptyState('vault');
    state.head = { rev: 'old', state: 'AQ==' };
    state.mirror = { existing: { rkey: 'existing', cid: 'oldcid', blobCid: 'blob', path: 'old.md', hash: 'hash', size: 3, mtime: 1 } };
    const original = JSON.stringify(state.mirror);
    const records = [
      { collection, rkey: 'one', cid: cid('onecid'), record: { path: 'one.md' } },
      { collection, rkey: 'bad', cid: cid('badcid'), record: { path: 'bad.md', invalid: true } },
    ];
    const pull = { type, head: { rev: 'new', state: new Uint8Array([2]) }, [type === 'snapshot' ? 'records' : 'changes']: records };
    const env = await setup({ state, pull });
    await cycle(env);
    expect(state.head?.rev).toBe('old');
    expect(JSON.stringify(state.mirror)).toBe(original);
    expect(env.vault.modifyBinary).not.toHaveBeenCalled();
    expect(env.statuses).toContain('error');
  });

  it('does not delete local files or forget the base when the remote file is oversize', async () => {
    const hash = await sha256Hex(utf8('old'));
    const state = emptyState('vault');
    const rkey = 'key';
    state.base['note.md'] = { rkey, hash };
    const pull = { type: 'snapshot', head: { rev: 'new', state: new Uint8Array([2]) }, records: [{ collection, rkey, cid: cid('cid'), record: { path: 'note.md', size: 100 } }] };
    const env = await setup({ state, local: { 'note.md': 'old' }, pull, maxMB: 0.00001 });
    await cycle(env);
    expect(env.app.fileManager.trashFile).not.toHaveBeenCalled();
    expect(env.remote.deleteFile).not.toHaveBeenCalled();
    expect(state.base['note.md']).toEqual({ rkey, hash });
  });

  it('retains a base whose size is unknown when neither side has the file', async () => {
    const state = emptyState('vault');
    state.base['note.md'] = { rkey: 'key', hash: 'hash' };
    const env = await setup({ state });
    await cycle(env);
    expect(state.base['note.md']).toEqual({ rkey: 'key', hash: 'hash' });
  });

  it('does not trash a file changed while the local scan reads it', async () => {
    const hash = await sha256Hex(utf8('old'));
    const state = emptyState('vault');
    state.base['note.md'] = { rkey: 'key', hash };
    const env = await setup({ state, local: { 'note.md': 'old' } });
    env.vault.readBinary.mockImplementationOnce(async file => {
      const old = utf8('old').buffer;
      env.content.set(file.path, 'new');
      file.stat.mtime = 2;
      return old;
    });
    await cycle(env);
    expect(env.app.fileManager.trashFile).not.toHaveBeenCalled();
  });

  it('checks remote CID before deleting a remotely changed record', async () => {
    const hash = await sha256Hex(utf8('old'));
    const state = emptyState('vault');
    state.base['note.md'] = { rkey: 'key', hash };
    state.localCache['note.md'] = { size: 3, mtime: 1, hash };
    const pull = { type: 'snapshot', head: { rev: 'new', state: new Uint8Array([2]) }, records: [{ collection, rkey: 'key', cid: cid('cid'), record: { path: 'note.md' } }] };
    const env = await setup({ state, pull, remoteCid: 'new-cid' });
    await cycle(env);
    expect(env.remote.getFileCid).toHaveBeenCalledWith('key');
    expect(env.remote.deleteFile).not.toHaveBeenCalled();
    expect(state.base['note.md']).toEqual({ rkey: 'key', hash });
  });

  it('waits for the in-flight pull and final save before shutdown resolves', async () => {
    const env = await setup();
    let release!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    vi.mocked(env.remote.pull).mockImplementation(async () => {
      await blocked;
      return { type: 'empty' };
    });
    env.engine.requestSync('manual');
    await vi.waitFor(() => expect(env.remote.pull).toHaveBeenCalled());
    let stopped = false;
    const shutdown = env.engine.stopAndWait().then(() => { stopped = true; });
    await Promise.resolve();
    expect(stopped).toBe(false);
    release();
    await shutdown;
    expect(stopped).toBe(true);
    expect(env.store.save).toHaveBeenCalledOnce();
  });
});
