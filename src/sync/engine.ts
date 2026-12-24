import { Notice, TFile, type App, type EventRef } from 'obsidian';
import { XrpcResponseError } from '@atproto/lex';
import { io } from '../lexicons/index.js';
import { classifyError, InvalidRemoteFileError, isValidMeta, parseCid, type RemoteVault } from '../remote';
import { fromBase64, fromUtf8, sha256Hex, toBase64, utf8 } from './bytes';
import type { VaultCodec } from './codec';
import { keepPluginEnabled, planConfig } from './config-plan';
import { configCategory, isConfigPath, NEEDS_ENCRYPTION, pluginOf, type ConfigCategory, type ConfigScope } from './config-rules';
import { VaultFiles, type LocalFiles } from './files';
import { conflictCopyPath, isMergeable, mergeText } from './merge';
import { planSync, type Action, type BaseEntry, type LocalFile, type RemoteFile } from './planner';
import { isPortable, isSyncable } from './rules';
import type { SyncState } from './state';
import type { BaseCache, StateStore } from './store';

export type SyncStatus = 'idle' | 'syncing' | 'offline' | 'paused' | 'error' | 'signed-out' | 'disabled';
export interface SyncProgress { phase: 'Scanning' | 'Syncing'; done: number; total: number }
export interface SyncSettings {
  vault?: { skey: string };
  autoSync: boolean;
  pollIntervalSec: number;
  excludedFolders: string[];
  maxFileSizeMB: number;
  deviceId: string;
  deviceName: string;
  configSync: Record<ConfigCategory, boolean>;
  excludedPlugins: string[];
}
export interface SyncEngineDeps {
  app: App;
  getSettings(): SyncSettings;
  getRemote(): Promise<RemoteVault>;
  codec: VaultCodec;
  store: StateStore;
  baseCache: BaseCache;
  config: LocalFiles;
  configScope: ConfigScope;
  /** Config files were replaced or removed; Obsidian may need a reload to pick them up. */
  onConfigApplied(): void;
  onStatus(status: SyncStatus, detail?: string, progress?: SyncProgress): void;
  confirm(message: string): Promise<boolean>;
  registerEvent?(event: EventRef): void;
  registerInterval?(id: number): void;
}
type Reason = 'startup' | 'local-change' | 'poll' | 'manual';
const MAX_BASE_BYTES = 1024 * 1024;
const ACTION_LABELS: Record<Action['kind'], string> = {
  upload: 'Uploading', download: 'Downloading', deleteLocal: 'Trashing', deleteRemote: 'Deleting remote',
  conflict: 'Resolving', adopt: 'Checking', forget: 'Checking',
};

async function parallel<T>(items: T[], concurrency: number, fn: (item: T) => Promise<void>): Promise<void> {
  let index = 0;
  let error: unknown;
  let failed = false;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (!failed && index < items.length) {
      const item = items[index++];
      try { await fn(item); } catch (e) { failed = true; error = e; }
    }
  });
  await Promise.all(workers);
  if (failed) throw error;
}

export class SyncEngine {
  private state?: SyncState;
  private running = false;
  private active?: Promise<void>;
  private rerun = false;
  private paused = false;
  private stopped = true;
  private disabled = false;
  private debounce?: number;
  private timer?: number;
  private backoff = 0;
  private events: EventRef[] = [];
  private readonly notes: LocalFiles;
  private readonly rejoining = new Set<ConfigCategory>();
  private configApplied = false;
  private readonly reportedNames = new Set<string>();
  private readonly visibility = () => { if (!document.hidden) this.requestSync('poll'); };

  constructor(private readonly deps: SyncEngineDeps) { this.notes = new VaultFiles(deps.app); }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.disabled = false;
    const vault = this.deps.app.vault;
    const changed = (path: string, size = 0) => {
      const s = this.rules();
      if (isSyncable(path, s, size)) this.requestSync('local-change');
    };
    for (const event of [
      vault.on('create', file => changed(file.path, file instanceof TFile ? file.stat.size : 0)),
      vault.on('modify', file => changed(file.path, file instanceof TFile ? file.stat.size : 0)),
      vault.on('delete', file => changed(file.path)),
      vault.on('rename', (file, oldPath) => { changed(oldPath); changed(file.path, file instanceof TFile ? file.stat.size : 0); }),
    ]) { this.events.push(event); this.deps.registerEvent?.(event); }
    document.addEventListener('visibilitychange', this.visibility);
    this.restartTimers();
  }

  restartTimers(): void {
    if (this.timer !== undefined) window.clearTimeout(this.timer);
    this.timer = undefined;
    if (this.stopped || this.disabled) return;
    const delay = Math.max(this.deps.getSettings().pollIntervalSec * 1000, this.backoff);
    this.timer = window.setTimeout(() => { this.timer = undefined; this.requestSync('poll'); this.restartTimers(); }, delay);
  }

  stop(): void {
    this.stopped = true;
    this.rerun = false;
    if (this.debounce !== undefined) window.clearTimeout(this.debounce);
    if (this.timer !== undefined) window.clearTimeout(this.timer);
    this.debounce = this.timer = undefined;
    document.removeEventListener('visibilitychange', this.visibility);
    for (const event of this.events) this.deps.app.vault.offref(event);
    this.events = [];
  }

  /** Wait for in-flight I/O and the final state save before clearing or rebinding a vault. */
  async stopAndWait(): Promise<void> {
    this.stop();
    while (this.active) {
      const active = this.active;
      await active;
      if (this.active === active) this.active = undefined;
    }
  }

  requestSync(reason: Reason): void {
    if (this.stopped || this.disabled) return;
    if ((reason === 'poll' || reason === 'local-change') && !this.deps.getSettings().autoSync) return;
    if (reason === 'poll' && document.hidden) return;
    if (reason === 'manual') this.paused = false;
    if (this.paused) return;
    if (reason === 'local-change') {
      if (this.debounce !== undefined) window.clearTimeout(this.debounce);
      this.debounce = window.setTimeout(() => { this.debounce = undefined; this.schedule(); }, 3000);
      return;
    }
    if (this.debounce !== undefined) window.clearTimeout(this.debounce);
    this.debounce = undefined;
    this.schedule();
  }

  /** Sync a newly enabled category as if this device had never synced it: the remote version wins. */
  joinConfig(category: ConfigCategory): void {
    this.rejoining.add(category);
    this.requestSync('manual');
  }

  private schedule(): void {
    if (this.running) { this.rerun = true; return; }
    this.active = this.run();
  }

  private rules() {
    const settings = this.deps.getSettings();
    return { excludedFolders: settings.excludedFolders, maxFileBytes: settings.maxFileSizeMB * 1024 * 1024 };
  }

  private accepts(path: string, size: number): boolean {
    const rules = this.rules();
    if (this.isConfig(path)) return size <= rules.maxFileBytes && this.syncsConfig(path);
    return isSyncable(path, rules, size) && isPortable(path);
  }

  /** Whether this device syncs a config file, in either direction. */
  private syncsConfig(path: string): boolean {
    const { configSync, excludedPlugins } = this.deps.getSettings();
    const category = configCategory(path, this.deps.configScope);
    if (!category || !configSync[category] || (NEEDS_ENCRYPTION[category] && !this.deps.codec.encrypted)) return false;
    const plugin = pluginOf(path, this.deps.configScope)?.toLowerCase();
    return !plugin || !excludedPlugins.some(id => id.toLowerCase() === plugin);
  }

  private reportNames(paths: string[]): void {
    const added = paths.filter(path => !this.reportedNames.has(path));
    if (!added.length) return;
    for (const path of added) this.reportedNames.add(path);
    const more = added.length > 3 ? ` and ${added.length - 3} more` : '';
    new Notice(`ATProto Sync: not synced because some devices do not allow the name: ${added.slice(0, 3).join(', ')}${more}. ` +
      'File and folder names cannot contain \\ : * ? " < > | or end with a dot or space.', 15000);
  }

  private isConfig(path: string): boolean { return isConfigPath(path, this.deps.configScope); }
  private filesFor(path: string): LocalFiles { return this.isConfig(path) ? this.deps.config : this.notes; }

  /**
   * Forget what this device last synced for config files it no longer syncs (hidden paths are always config).
   * Otherwise files removed while a category was off would be deleted everywhere once it is on again.
   */
  private dropConfigBases(state: SyncState): void {
    for (const path of Object.keys(state.base)) {
      if (!path.startsWith('.')) continue;
      const category = configCategory(path, this.deps.configScope);
      if (!category || !this.syncsConfig(path) || this.rejoining.has(category)) delete state.base[path];
    }
    this.rejoining.clear();
  }

  private async run(): Promise<void> {
    this.running = true;
    try {
      for (let i = 0; i < 3 && !this.stopped && !this.paused; i++) {
        this.rerun = false;
        await this.cycle();
        if (!this.rerun || i === 2) { this.rerun = false; break; }
      }
    } catch (error) {
      this.rerun = false;
      console.warn('ATProto sync failed', error);
      const kind = classifyError(error);
      if (kind === 'offline') {
        this.backoff = this.backoff ? Math.min(this.backoff * 2, 300000) : 30000;
        this.restartTimers();
        this.deps.onStatus('offline');
      } else if (kind === 'auth') this.deps.onStatus('signed-out');
      else if (kind === 'space-gone') {
        this.disabled = true;
        this.restartTimers();
        this.deps.onStatus('disabled');
        new Notice('The remote vault no longer exists.');
      } else this.deps.onStatus('error', error instanceof Error ? error.message : String(error));
    } finally {
      if (this.state) {
        try { await this.deps.store.save(this.state); }
        catch (error) { console.warn('Could not save sync state', error); this.deps.onStatus('error', 'Could not save sync state'); }
      }
      this.running = false;
      if (this.rerun && !this.stopped && !this.paused && !this.disabled) this.schedule();
    }
  }

  private async pull(remote: RemoteVault, state: SyncState): Promise<void> {
    const head = state.head && { rev: state.head.rev, state: fromBase64(state.head.state) };
    const result = await remote.pull(head, (collection, rkey) =>
      collection === io.github.obsidat.sync.file.$type && state.mirror[rkey] ? parseCid(state.mirror[rkey].cid) : null);
    if (result.type === 'empty') { state.mirror = {}; state.head = undefined; return; }
    const mirror = result.type === 'snapshot' ? {} as Record<string, RemoteFile> : { ...state.mirror };
    const records = result.type === 'snapshot' ? result.records : result.changes;
    for (const record of records) {
      if (record.collection !== io.github.obsidat.sync.file.$type) continue;
      if (!record.cid) { delete mirror[record.rkey]; continue; }
      // Validate every returned file, including unchanged CIDs, before committing either mirror or head.
      if (!record.record) throw new InvalidRemoteFileError(record.rkey);
      mirror[record.rkey] = await remote.toRemoteFile(record.rkey, record.cid.toString(), record.record, this.deps.codec);
    }
    const paths = new Set<string>();
    for (const file of Object.values(mirror)) {
      if (paths.has(file.path)) throw new InvalidRemoteFileError(file.rkey);
      paths.add(file.path);
    }
    state.mirror = mirror;
    state.head = { rev: result.head.rev, state: toBase64(result.head.state) };
  }

  private async cycle(): Promise<void> {
    this.deps.onStatus('syncing');
    const settings = this.deps.getSettings();
    if (!settings.vault) throw new Error('No vault selected');
    if (!this.state) {
      this.state = await this.deps.store.load(settings.vault.skey);
      // Vault paths are arbitrary strings, including JavaScript prototype keys.
      this.state.base = Object.assign(Object.create(null), this.state.base);
      this.state.localCache = Object.assign(Object.create(null), this.state.localCache);
      this.state.tooLarge = Object.assign(Object.create(null), this.state.tooLarge);
    }
    const state = this.state;
    this.dropConfigBases(state);
    const remote = await this.deps.getRemote();
    await this.pull(remote, state);
    const files = await this.notes.scan(() => true);
    if (Object.values(settings.configSync).some(Boolean)) files.push(...await this.deps.config.scan(path => this.syncsConfig(path)));
    const allLocal = new Map(files.map(file => [file.path, file]));
    const local = new Map<string, LocalFile>();
    const excluded = new Set<string>();
    const unportable = files.map(file => file.path).filter(path => !isPortable(path) && isSyncable(path, this.rules(), 0));
    this.reportNames(unportable);
    let scanned = 0;
    await parallel(files, 8, async file => {
      scanned++;
      const { path, mtime, size } = file;
      if (!this.accepts(path, size)) { excluded.add(path); return; }
      let cached = state.localCache[path];
      if (!cached || cached.mtime !== mtime || cached.size !== size) {
        this.deps.onStatus('syncing', path, { phase: 'Scanning', done: scanned, total: files.length });
        const source = this.filesFor(path);
        const bytes = await source.read(path);
        const now = await source.stat(path);
        if (now?.mtime !== mtime || now.size !== size) {
          excluded.add(path);
          this.rerun = true;
          return;
        }
        cached = { mtime, size, hash: await sha256Hex(bytes) };
        state.localCache[path] = cached;
      }
      if (state.tooLarge[path] === cached.hash) { excluded.add(path); return; }
      delete state.tooLarge[path];
      local.set(path, { path, ...cached });
    });
    for (const file of Object.values(state.mirror)) if (!this.accepts(file.path, file.size)) excluded.add(file.path);
    const remoteFiles = new Map<string, RemoteFile>();
    for (const file of Object.values(state.mirror)) if (!excluded.has(file.path)) remoteFiles.set(file.path, file);
    const base = new Map<string, BaseEntry>();
    for (const [path, entry] of Object.entries(state.base)) {
      const knownSize = allLocal.get(path)?.size ?? state.mirror[entry.rkey]?.size ?? state.localCache[path]?.size;
      if (knownSize !== undefined && this.accepts(path, knownSize) && !excluded.has(path)) base.set(path, entry);
    }
    const sides = { local: new Map([...local].filter(([p]) => !excluded.has(p))), remote: remoteFiles, base };
    const actions = planConfig(planSync(sides), sides, this.deps.configScope, Date.now());
    const threshold = Math.max(10, Math.floor(0.2 * Object.keys(state.base).length));
    for (const [kind, message] of [['deleteLocal', 'Remote vault wants to trash'], ['deleteRemote', 'Local changes delete']] as const) {
      const count = actions.filter(action => action.kind === kind).length;
      if (count > threshold && !await this.deps.confirm(`${message} ${count} ${kind === 'deleteLocal' ? 'local' : 'remote'} files. Apply?`)) {
        this.paused = true;
        this.deps.onStatus('paused', 'deletions pending confirmation');
        return;
      }
    }
    let failures = 0, configFailures = 0, wroteRemote = false, done = 0;
    await parallel(actions, 4, async action => {
      if (this.stopped) return;
      const detail = `${ACTION_LABELS[action.kind]} ${action.path}`;
      this.deps.onStatus('syncing', detail, { phase: 'Syncing', done, total: actions.length });
      try {
        if (await this.execute(action, state, remote, local, remoteFiles)) wroteRemote = true;
      } catch (error) {
        const kind = classifyError(error);
        if (kind === 'auth' || kind === 'offline' || kind === 'space-gone') throw error;
        failures++;
        if (this.isConfig(action.path)) configFailures++;
        console.warn(`ATProto sync: ${action.kind} ${action.path} failed`, error);
      }
      this.deps.onStatus('syncing', detail, { phase: 'Syncing', done: ++done, total: actions.length });
    });
    // Hold the reload prompt until the whole set has arrived.
    if (this.configApplied && !configFailures && !this.stopped) {
      this.configApplied = false;
      this.deps.onConfigApplied();
    }
    if (wroteRemote) await this.pull(remote, state);
    this.backoff = 0;
    this.restartTimers();
    const skipped = unportable.length ? `, ${unportable.length} skipped because of their names` : '';
    this.deps.onStatus('idle', (failures ? `${failures} files failed` : `Synced ${new Date().toLocaleTimeString()}`) + skipped);
  }

  private async readUnchanged(path: string, scanned: LocalFile | undefined): Promise<Uint8Array | null> {
    if (!scanned) return null;
    const files = this.filesFor(path);
    const unchanged = async () => {
      const stat = await files.stat(path);
      return stat?.mtime === scanned.mtime && stat.size === scanned.size;
    };
    if (!await unchanged()) return null;
    const bytes = await files.read(path);
    return await sha256Hex(bytes) === scanned.hash && await unchanged() ? bytes : null;
  }

  private async remoteBytes(remote: RemoteVault, file: RemoteFile): Promise<Uint8Array> {
    const bytes = await this.deps.codec.decodeBlob(await remote.downloadBlob(file.blobCid), file.rkey);
    if (await sha256Hex(bytes) !== file.hash || bytes.length !== file.size) throw new Error(`Remote content hash or size mismatch: ${file.path}`);
    return bytes;
  }

  private async cacheBase(file: RemoteFile | LocalFile, rkey: string, bytes: Uint8Array): Promise<void> {
    if (isMergeable(file.path) && bytes.length <= MAX_BASE_BYTES) await this.deps.baseCache.set(rkey, fromUtf8(bytes));
    else await this.deps.baseCache.delete(rkey);
  }

  private async writeLocal(path: string, bytes: Uint8Array, mtime: number, scanned?: LocalFile): Promise<boolean> {
    const files = this.filesFor(path);
    const unchanged = await files.stat(path) ? await this.readUnchanged(path, scanned) !== null : !scanned;
    if (!unchanged) { this.rerun = true; return false; }
    await files.write(path, bytes, mtime);
    if (this.isConfig(path)) this.configApplied = true;
    return true;
  }

  private async execute(action: Action, state: SyncState, remote: RemoteVault, local: Map<string, LocalFile>, remoteFiles: Map<string, RemoteFile>): Promise<boolean> {
    const path = action.path, l = local.get(path), r = remoteFiles.get(path), b = state.base[path];
    const vault = this.deps.app.vault, files = this.filesFor(path), config = this.isConfig(path);
    if (action.kind === 'forget') { if (b) { await this.deps.baseCache.delete(b.rkey); delete state.base[path]; } return false; }
    if (action.kind === 'adopt') {
      const current = await this.readUnchanged(path, l);
      if (!current || !r) { this.rerun = true; return false; }
      await this.cacheBase(r, r.rkey, current);
      state.base[path] = { rkey: r.rkey, hash: r.hash };
      return false;
    }
    if (action.kind === 'deleteLocal') {
      const current = await this.readUnchanged(path, l);
      if (!current) { this.rerun = true; return false; }
      await files.remove(path);
      if (config) this.configApplied = true;
      if (b) await this.deps.baseCache.delete(b.rkey);
      delete state.base[path]; delete state.localCache[path];
      return false;
    }
    if (action.kind === 'deleteRemote') {
      if (!r) return false;
      if (await files.stat(path) || await remote.getFileCid(r.rkey) !== r.cid) { this.rerun = true; return false; }
      // Recheck local absence after the network round trip.
      if (await files.stat(path)) { this.rerun = true; return false; }
      await remote.deleteFile(r.rkey);
      if (b) await this.deps.baseCache.delete(b.rkey);
      delete state.base[path];
      return true;
    }
    if (action.kind === 'upload') {
      const current = await this.readUnchanged(path, l);
      if (!current || !l) { this.rerun = true; return false; }
      if (!isValidMeta(l)) throw new Error('Other devices would reject this file');
      const rkey = await this.deps.codec.rkeyFor(path);
      if (await remote.getFileCid(rkey) !== (state.mirror[rkey]?.cid ?? null)) { this.rerun = true; return false; }
      const stored = await this.deps.codec.encodeBlob(current, rkey);
      let blob;
      try { blob = await remote.uploadBlob(stored); }
      catch (error) {
        if (error instanceof XrpcResponseError && (error.status === 413 || /too large|BlobTooLarge/i.test(`${error.error} ${error.message}`))) {
          state.tooLarge[path] = l.hash;
          new Notice(`ATProto sync: ${path} is too large to upload`);
          return false;
        }
        throw error;
      }
      const fields = await this.deps.codec.encodeMeta(l, rkey);
      if (await remote.getFileCid(rkey) !== (state.mirror[rkey]?.cid ?? null)) { this.rerun = true; return false; }
      await remote.putFile(rkey, { ...fields, blob, updatedAt: new Date().toISOString(), deviceId: this.deps.getSettings().deviceId });
      state.base[path] = { rkey, hash: l.hash };
      await this.cacheBase(l, rkey, current);
      return true;
    }
    if (!r) return false;
    const bytes = await this.remoteBytes(remote, r);
    if (action.kind === 'download') {
      const { configDir, pluginId } = this.deps.configScope;
      const content = path === `${configDir}/community-plugins.json` ? keepPluginEnabled(bytes, pluginId) : bytes;
      if (!await this.writeLocal(path, content, r.mtime, l)) return false;
      const stat = await files.stat(path);
      if (stat && content === bytes) state.localCache[path] = { mtime: stat.mtime, size: stat.size, hash: r.hash };
      else { delete state.localCache[path]; this.rerun = true; }
      state.base[path] = { rkey: r.rkey, hash: r.hash };
      await this.cacheBase(r, r.rkey, bytes);
      return false;
    }
    const current = await this.readUnchanged(path, l);
    if (!current || !l) { this.rerun = true; return false; }
    const remoteText = fromUtf8(bytes), localText = fromUtf8(current);
    const baseText = b && isMergeable(path) && current.length <= MAX_BASE_BYTES && bytes.length <= MAX_BASE_BYTES
      ? await this.deps.baseCache.get(b.rkey, b.hash) : null;
    const merged = baseText !== null && baseText !== undefined ? mergeText(baseText, localText, remoteText) : null;
    if (merged !== null) {
      const file = vault.getAbstractFileByPath(path);
      if (!(file instanceof TFile)) { this.rerun = true; return false; }
      let applied = false;
      await vault.process(file, text => { if (text !== localText) return text; applied = true; return merged; });
      if (!applied) { this.rerun = true; return false; }
      state.base[path] = { rkey: r.rkey, hash: r.hash };
      await this.cacheBase(r, r.rkey, bytes);
      this.rerun = true;
      new Notice(`Merged conflicting edits in ${path}`);
      return false;
    }
    const remoteWins = r.mtime > l.mtime;
    if (!await this.readUnchanged(path, l)) { this.rerun = true; return false; }
    const device = this.deps.getSettings().deviceName.replace(/[\\/:<>"|?*\x00-\x1f]/g, '_');
    const desired = conflictCopyPath(path, device, new Date());
    const dot = desired.lastIndexOf('.'), slash = desired.lastIndexOf('/');
    const stem = dot > slash + 1 ? desired.slice(0, dot) : desired;
    const ext = stem === desired ? '' : desired.slice(dot);
    let copy = desired, n = 2;
    while (vault.getAbstractFileByPath(copy)) copy = `${stem} ${n++}${ext}`;
    await vault.createBinary(copy, Uint8Array.from(remoteWins ? current : bytes).buffer);
    if (remoteWins && !await this.writeLocal(path, bytes, r.mtime, l)) return false;
    state.base[path] = { rkey: r.rkey, hash: r.hash };
    await this.cacheBase(r, r.rkey, bytes);
    this.rerun = true;
    new Notice(`Conflict in ${path}: kept the newer version, saved the other as ${copy}`);
    return false;
  }
}
