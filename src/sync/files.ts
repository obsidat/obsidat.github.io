import { TFile, type App } from 'obsidian';

export interface LocalStat { path: string; mtime: number; size: number }

export interface LocalFiles {
  /**
   * List local files; those not wanted may be left out.
   * Must throw rather than return a partial list: a missing file is treated as deleted.
   */
  scan(wants: (path: string) => boolean): Promise<LocalStat[]>;
  stat(path: string): Promise<LocalStat | null>;
  read(path: string): Promise<Uint8Array>;
  /** Creates the file and its parent folders if needed. */
  write(path: string, bytes: Uint8Array, mtime: number): Promise<void>;
  remove(path: string): Promise<void>;
}

const parentOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));

/** Notes and attachments, through the vault API so that Obsidian's index stays current. */
export class VaultFiles implements LocalFiles {
  constructor(private readonly app: App) {}

  async scan(): Promise<LocalStat[]> {
    return this.app.vault.getFiles().map(({ path, stat }) => ({ path, mtime: stat.mtime, size: stat.size }));
  }

  async stat(path: string): Promise<LocalStat | null> {
    const file = this.app.vault.getAbstractFileByPath(path);
    return file instanceof TFile ? { path, mtime: file.stat.mtime, size: file.stat.size } : null;
  }

  async read(path: string): Promise<Uint8Array> {
    return new Uint8Array(await this.app.vault.readBinary(this.file(path)));
  }

  async write(path: string, bytes: Uint8Array, mtime: number): Promise<void> {
    const { vault } = this.app;
    const data = Uint8Array.from(bytes).buffer;
    if (vault.getAbstractFileByPath(path)) { await vault.modifyBinary(this.file(path), data, { mtime }); return; }
    let dir = '';
    for (const part of parentOf(path).split('/').filter(Boolean)) {
      dir = dir ? `${dir}/${part}` : part;
      if (vault.getAbstractFileByPath(dir)) continue;
      try { await vault.createFolder(dir); }
      catch (error) { if (!vault.getAbstractFileByPath(dir)) throw error; }
    }
    await vault.createBinary(path, data, { ctime: mtime, mtime });
  }

  async remove(path: string): Promise<void> {
    await this.app.fileManager.trashFile(this.file(path));
  }

  private file(path: string): TFile {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) throw new Error(`File not found: ${path}`);
    return file;
  }
}

const BACKUPS_KEPT = 10;

/** Files in the config folder. The vault API does not cover them, so this uses the adapter. */
export class ConfigFiles implements LocalFiles {
  private readonly backupRoot: string;
  private batch = '';
  private pruned = false;

  constructor(private readonly app: App, pluginDir: string) { this.backupRoot = `${pluginDir}/config-backup`; }

  async scan(wants: (path: string) => boolean): Promise<LocalStat[]> {
    const { adapter, configDir } = this.app.vault;
    this.batch = new Date().toISOString().replace(/[:.]/g, '-');
    this.pruned = false;
    const root = await adapter.list(configDir);
    // This plugin runs from a subfolder, so an empty listing is a failed one.
    if (!root.folders.length) throw new Error(`Could not list ${configDir}`);
    const paths = [...root.files];
    if (root.folders.includes(`${configDir}/snippets`)) paths.push(...(await adapter.list(`${configDir}/snippets`)).files);
    if (root.folders.includes(`${configDir}/themes`)) {
      for (const theme of (await adapter.list(`${configDir}/themes`)).folders) paths.push(`${theme}/manifest.json`, `${theme}/theme.css`);
    }
    if (root.folders.includes(`${configDir}/plugins`)) {
      for (const plugin of (await adapter.list(`${configDir}/plugins`)).folders) {
        paths.push(`${plugin}/manifest.json`, `${plugin}/main.js`, `${plugin}/styles.css`, `${plugin}/data.json`);
      }
    }
    const stats = await Promise.all(paths.filter(wants).map(path => this.stat(path)));
    return stats.filter(stat => stat !== null);
  }

  async stat(path: string): Promise<LocalStat | null> {
    const stat = await this.app.vault.adapter.stat(path);
    return stat?.type === 'file' ? { path, mtime: Math.round(stat.mtime), size: stat.size } : null;
  }

  async read(path: string): Promise<Uint8Array> {
    return new Uint8Array(await this.app.vault.adapter.readBinary(path));
  }

  async write(path: string, bytes: Uint8Array, mtime: number): Promise<void> {
    await this.backup(path);
    await this.createFolders(parentOf(path));
    await this.app.vault.adapter.writeBinary(path, Uint8Array.from(bytes).buffer, { mtime });
  }

  async remove(path: string): Promise<void> {
    const { adapter, configDir } = this.app.vault;
    await this.backup(path);
    await adapter.remove(path);
    const dir = parentOf(path);
    if (!dir.startsWith(`${configDir}/themes/`) && !dir.startsWith(`${configDir}/plugins/`)) return;
    const { files, folders } = await adapter.list(dir);
    if (!files.length && !folders.length) await adapter.rmdir(dir, false);
  }

  private async backup(path: string): Promise<void> {
    const { adapter, configDir } = this.app.vault;
    if (!await adapter.exists(path)) return;
    const target = `${this.backupRoot}/${this.batch}/${path.slice(configDir.length + 1)}`;
    await this.createFolders(parentOf(target));
    await adapter.copy(path, target);
    if (this.pruned) return;
    this.pruned = true;
    const batches = (await adapter.list(this.backupRoot)).folders.sort();
    for (const old of batches.slice(0, -BACKUPS_KEPT)) await adapter.rmdir(old, true);
  }

  private async createFolders(path: string): Promise<void> {
    const { adapter } = this.app.vault;
    let dir = '';
    for (const part of path.split('/')) {
      dir = dir ? `${dir}/${part}` : part;
      if (await adapter.exists(dir)) continue;
      try { await adapter.mkdir(dir); }
      catch (error) { if (!await adapter.exists(dir)) throw error; }
    }
  }
}
