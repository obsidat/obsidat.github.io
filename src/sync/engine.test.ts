import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { App } from 'obsidian';
import type { RemoteVault } from '../remote';
import { createCodec } from './codec';
import { sha256Hex, utf8 } from './bytes';
import { emptyState, type SyncState } from './state';
import type { BaseCache, StateStore } from './store';
import type { LocalFiles } from './files';
import type { ConfigCategory } from './config-rules';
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

type ConfigFile = { text: string; mtime: number };
async function setup(options: { state?: SyncState; local?: Record<string, string>; pull?: unknown; remoteCid?: string | null; maxMB?: number; config?: Record<string, ConfigFile>; configSync?: ConfigCategory[]; encrypted?: boolean; excludedPlugins?: string[] } = {}) {
  // Contents stay readable: only the flag matters to the engine.
  const codec = { ...createCodec(null), encrypted: !!options.encrypted };
  const state = options.state ?? emptyState('vault');
  const content = new Map(Object.entries(options.local ?? {}));
  const files = new Map<string, TFile>();
  for (const [path, text] of content) files.set(path, new (TFile as unknown as new (path: string, text: string) => TFile)(path, text));
  const configContent = new Map(Object.entries(options.config ?? {}));
  const configStat = (path: string) => {
    const file = configContent.get(path);
    return file ? { path, mtime: file.mtime, size: utf8(file.text).length } : null;
  };
  const config = {
    scan: vi.fn(async (wants: (path: string) => boolean) => [...configContent.keys()].filter(wants).map(path => configStat(path)!)),
    stat: vi.fn(async (path: string) => configStat(path)),
    read: vi.fn(async (path: string) => utf8(configContent.get(path)!.text)),
    write: vi.fn(async (path: string, bytes: Uint8Array, mtime: number) => { configContent.set(path, { text: new TextDecoder().decode(bytes), mtime }); }),
    remove: vi.fn(async (path: string) => { configContent.delete(path); }),
  } satisfies LocalFiles;
  const onConfigApplied = vi.fn();
  const vault = {
    configDir: '.obsidian',
    getFiles: () => [...files.values()],
    getAbstractFileByPath: (path: string) => files.get(path) ?? null,
    readBinary: vi.fn(async (file: TFile) => utf8(content.get(file.path)!).buffer),
    on: vi.fn(() => ({})), offref: vi.fn(),
    createBinary: vi.fn(), modifyBinary: vi.fn(), createFolder: vi.fn(), process: vi.fn(),
  };
  const app = { vault, fileManager: { trashFile: vi.fn() } } as unknown as App;
  const settings: SyncSettings = { vault: { skey: 'vault' }, autoSync: true, pollIntervalSec: 300, excludedFolders: [], maxFileSizeMB: options.maxMB ?? 50, deviceId: 'device', deviceName: 'desktop', excludedPlugins: options.excludedPlugins ?? [],
    configSync: { core: false, appearance: false, plugins: false, pluginData: false, ...Object.fromEntries((options.configSync ?? []).map(category => [category, true])) } };
  const remote = {
    pull: vi.fn(async () => options.pull ?? { type: 'empty' }),
    downloadBlob: vi.fn(async () => utf8('old')),
    toRemoteFile: vi.fn(async (rkey: string, recordCid: string, record: { path: string; invalid?: boolean; size?: number; mtime?: number }) => {
      if (record.invalid) throw new Error('invalid remote file');
      return { rkey, cid: recordCid, blobCid: 'blob', path: record.path, hash: await sha256Hex(utf8('old')), size: record.size ?? 3, mtime: record.mtime ?? 1 };
    }),
    getFileCid: vi.fn(async () => options.remoteCid ?? null), deleteFile: vi.fn(), uploadBlob: vi.fn(), putFile: vi.fn(),
  } as unknown as RemoteVault;
  const store = { load: vi.fn(async () => state), save: vi.fn(async () => {}), clear: vi.fn() } as unknown as StateStore;
  const cache = { get: vi.fn(), set: vi.fn(), delete: vi.fn() } as unknown as BaseCache;
  const statuses: string[] = [];
  const progress: SyncProgress[] = [];
  const engine = new SyncEngine({ app, codec, getRemote: async () => remote, getSettings: () => settings, store, baseCache: cache, config, onConfigApplied, configScope: { configDir: '.obsidian', pluginId: 'atproto-sync', pluginFolder: 'dev-folder' }, onStatus: (s, _detail, p) => { statuses.push(s); if (p) progress.push(p); }, confirm: async () => true });
  engine.start();
  return { engine, state, remote, vault, app, store, statuses, progress, files, content, codec, config, configContent, onConfigApplied };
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

  it('neither reads files nor reports progress when nothing changed', async () => {
    const hash = await sha256Hex(utf8('old'));
    const state = emptyState('vault');
    state.base['note.md'] = { rkey: 'key', hash };
    state.localCache['note.md'] = { size: 3, mtime: 1, hash };
    const pull = { type: 'snapshot', head: { rev: 'new', state: new Uint8Array([2]) }, records: [{ collection, rkey: 'key', cid: cid('cid'), record: { path: 'note.md' } }] };
    const env = await setup({ state, local: { 'note.md': 'old' }, pull });
    await cycle(env);
    expect(env.vault.readBinary).not.toHaveBeenCalled();
    expect(env.progress).toEqual([]);
  });
});

describe('names some platforms refuse', () => {
  const name = 'What?.md';
  const record = (rkey: string, path: string) => ({ collection, rkey, cid: cid(rkey), record: { path } });
  const snapshot = (...records: ReturnType<typeof record>[]) => ({ type: 'snapshot', head: { rev: 'new', state: new Uint8Array([2]) }, records });

  it('skips the file and uploads the rest', async () => {
    const env = await setup({ local: { [name]: 'a', 'Etc./b.md': 'b', 'ok.md': 'c' } });
    await cycle(env);
    expect(vi.mocked(env.remote.putFile).mock.calls.map(([, fields]) => fields.path)).toEqual(['ok.md']);
    expect(env.statuses).not.toContain('error');
  });

  it('ignores one already in the vault and still downloads the rest', async () => {
    const env = await setup({ pull: snapshot(record('bad', name), record('good', 'ok.md')) });
    await cycle(env);
    expect(env.vault.createBinary).toHaveBeenCalledOnce();
    expect(env.vault.createBinary.mock.calls[0][0]).toBe('ok.md');
    expect(env.remote.deleteFile).not.toHaveBeenCalled();
    expect(env.statuses).not.toContain('error');
  });

  it('leaves both copies alone on the device that uploaded it', async () => {
    const state = emptyState('vault');
    state.base[name] = { rkey: 'bad', hash: await sha256Hex(utf8('old')) };
    const env = await setup({ state, local: { [name]: 'edited' }, pull: snapshot(record('bad', name)) });
    await cycle(env);
    expect(env.app.fileManager.trashFile).not.toHaveBeenCalled();
    expect(env.remote.deleteFile).not.toHaveBeenCalled();
    expect(env.remote.putFile).not.toHaveBeenCalled();
  });

  it('refuses to upload metadata that other devices would reject', async () => {
    const env = await setup({ local: { 'old.md': 'a', 'ok.md': 'b' } });
    env.files.get('old.md')!.stat.mtime = -1;
    await cycle(env);
    expect(vi.mocked(env.remote.putFile).mock.calls.map(([, fields]) => fields.path)).toEqual(['ok.md']);
  });
});

describe('config sync', () => {
  const path = '.obsidian/app.json';
  // The remote text is always 'old'.
  const snapshot = (mtime: number, remotePath = path) => ({
    type: 'snapshot', head: { rev: 'new', state: new Uint8Array([2]) },
    records: [{ collection, rkey: 'key', cid: cid('cid'), record: { path: remotePath, mtime } }],
  });
  const withBase = async (text: string) => {
    const state = emptyState('vault');
    state.base[path] = { rkey: 'key', hash: await sha256Hex(utf8(text)) };
    return state;
  };

  it('takes the remote version on first sync even when the local file is newer', async () => {
    const env = await setup({ config: { [path]: { text: 'fresh defaults', mtime: 99 } }, configSync: ['core'], pull: snapshot(1) });
    await cycle(env);
    expect(env.configContent.get(path)?.text).toBe('old');
    expect(env.remote.putFile).not.toHaveBeenCalled();
    expect(env.onConfigApplied).toHaveBeenCalledOnce();
  });

  it('keeps and uploads the newer local version once a base exists', async () => {
    const rkey = await createCodec(null).rkeyFor(path);
    const pull = snapshot(1);
    pull.records[0].rkey = rkey;
    const env = await setup({ state: await withBase('original'), config: { [path]: { text: 'local', mtime: 99 } }, configSync: ['core'], pull, remoteCid: 'cid' });
    await cycle(env);
    expect(env.remote.putFile).toHaveBeenCalledWith(rkey, expect.objectContaining({ path, hash: await sha256Hex(utf8('local')) }));
    expect(env.configContent.get(path)?.text).toBe('local');
    expect(env.config.write).not.toHaveBeenCalled();
    expect(env.vault.createBinary).not.toHaveBeenCalled();
  });

  it('takes the newer remote version once a base exists', async () => {
    const env = await setup({ state: await withBase('original'), config: { [path]: { text: 'local', mtime: 1 } }, configSync: ['core'], pull: snapshot(99) });
    await cycle(env);
    expect(env.configContent.get(path)?.text).toBe('old');
  });

  it('ignores remote and local config files while the category is off', async () => {
    const env = await setup({ config: { [path]: { text: 'local', mtime: 1 } }, configSync: ['appearance'], pull: snapshot(99) });
    await cycle(env);
    expect(env.configContent.get(path)?.text).toBe('local');
    expect(env.remote.putFile).not.toHaveBeenCalled();
    expect(env.remote.deleteFile).not.toHaveBeenCalled();
    expect(env.onConfigApplied).not.toHaveBeenCalled();
  });

  it('forgets the base of a category that is off', async () => {
    const env = await setup({ state: await withBase('old'), pull: snapshot(1) });
    await cycle(env);
    expect(env.state.base).toEqual({});
    expect(env.config.scan).not.toHaveBeenCalled();
  });

  it('restores a file removed while the category was off instead of deleting it remotely', async () => {
    const env = await setup({ state: await withBase('old'), configSync: ['core'], pull: snapshot(1), remoteCid: 'cid' });
    env.engine.joinConfig('core');
    await vi.waitFor(() => expect(env.statuses).toContain('idle'));
    env.engine.stop();
    expect(env.configContent.get(path)?.text).toBe('old');
    expect(env.remote.deleteFile).not.toHaveBeenCalled();
  });

  it('deletes nothing when the config folder cannot be read', async () => {
    const env = await setup({ state: await withBase('old'), configSync: ['core'], pull: snapshot(1), remoteCid: 'cid' });
    env.config.scan.mockRejectedValue(new Error('Could not list .obsidian'));
    await cycle(env);
    expect(env.statuses).toContain('error');
    expect(env.remote.deleteFile).not.toHaveBeenCalled();
    expect(env.state.base[path]).toBeDefined();
  });

  const all: ConfigCategory[] = ['core', 'appearance', 'plugins', 'pluginData'];

  it.each(['plugins/x/main.js', 'plugins/x/data.json', 'community-plugins.json'])('never syncs %s in an unencrypted vault', async file => {
    const env = await setup({ configSync: all, pull: snapshot(1, `.obsidian/${file}`), config: { '.obsidian/plugins/y/main.js': { text: 'y', mtime: 1 }, '.obsidian/plugins/y/manifest.json': { text: '{}', mtime: 1 } } });
    await cycle(env);
    expect(env.config.write).not.toHaveBeenCalled();
    expect(env.vault.createBinary).not.toHaveBeenCalled();
    expect(env.remote.deleteFile).not.toHaveBeenCalled();
    expect(env.remote.putFile).not.toHaveBeenCalled();
  });

  it('installs plugins in an encrypted vault, except this plugin and excluded ones', async () => {
    const pull = snapshot(1, '.obsidian/plugins/x/main.js');
    for (const [i, folder] of ['Skipped', 'atproto-sync', 'DEV-folder'].entries()) {
      pull.records.push({ collection, rkey: `key${i}`, cid: cid(`cid${i}`), record: { path: `.obsidian/plugins/${folder}/main.js`, mtime: 1 } });
    }
    const env = await setup({ encrypted: true, configSync: all, excludedPlugins: ['skipped'], pull });
    await cycle(env);
    expect([...env.configContent.keys()]).toEqual(['.obsidian/plugins/x/main.js']);
    expect(env.remote.deleteFile).not.toHaveBeenCalled();
  });

  it('stays enabled when the plugin list from another device leaves it out', async () => {
    const list = '.obsidian/community-plugins.json';
    const rkey = await createCodec(null).rkeyFor(list);
    const text = '["other"]';
    const pull = snapshot(1, list);
    pull.records[0].rkey = rkey;
    const env = await setup({ encrypted: true, configSync: all, pull, remoteCid: 'cid' });
    vi.mocked(env.remote.downloadBlob).mockResolvedValue(utf8(text));
    vi.mocked(env.remote.toRemoteFile).mockResolvedValue({ rkey, cid: 'cid', blobCid: 'blob', path: list, hash: await sha256Hex(utf8(text)), size: text.length, mtime: 1 });
    await cycle(env);
    expect(JSON.parse(env.configContent.get(list)!.text)).toEqual(['other', 'atproto-sync']);
    // The corrected list is sent back, so devices agree again.
    expect(env.remote.putFile).toHaveBeenCalledWith(rkey, expect.objectContaining({ path: list }));
  });

  it('holds the reload prompt while a config file is still failing', async () => {
    const pull = snapshot(1);
    pull.records.push({ collection, rkey: 'two', cid: cid('two'), record: { path: '.obsidian/hotkeys.json', mtime: 1 } });
    const env = await setup({ configSync: ['core'], pull });
    vi.mocked(env.remote.downloadBlob).mockRejectedValueOnce(new Error('download failed'));
    await cycle(env);
    expect(env.config.write).toHaveBeenCalledOnce();
    expect(env.onConfigApplied).not.toHaveBeenCalled();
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
