import { Notice, Platform, Plugin, TextFileView } from 'obsidian';
import { AtprotoAuth } from './auth';
import { PROTOCOL_ACTION, SETUP_ACTION } from './constants';
import { deleteVault, RemoteVault } from './remote';
import { DEFAULT_SETTINGS, loadSettings, secretId, type Settings } from './settings';
import { fromBase64 } from './sync/bytes';
import { createCodec } from './sync/codec';
import { SyncEngine, type SyncProgress, type SyncStatus } from './sync/engine';
import { ConfigFiles } from './sync/files';
import { BaseCache, StateStore } from './sync/store';
import { currentSetupUrl, joinFromLink } from './setup';
import { ConfirmModal, copySetupLink, SetupCodeModal } from './ui/connect';
import { SyncSettingsTab } from './ui/settings-tab';
import { shareClosure } from './share/closure';
import { ShareModal } from './share/modal';
import { shareFiles, unshareFile } from './share/share';

const STATUS_LABELS: Record<SyncStatus, string> = {
  syncing: '⟳ Syncing', idle: '✓ Synced', offline: '⚠ Offline', paused: '⏸ Paused',
  'signed-out': '✕ Sign-in needed', error: '✕ Error', disabled: 'Sync disabled',
};
/** Mobile has no status bar, so syncs of at least this many files show a progress notice. */
const MOBILE_NOTICE_MIN_FILES = 20;

export default class AtprotoSyncPlugin extends Plugin {
  declare settings: Settings;
  auth!: AtprotoAuth;
  engine?: SyncEngine;
  store!: StateStore;
  status: SyncStatus = 'disabled';
  statusDetail = '';
  progress?: SyncProgress;
  /** Set by the settings tab while it is open. */
  onStatusChange?: () => void;
  lastSync = 'Never';
  private statusBar?: HTMLElement;
  private progressNotice?: Notice;
  private reloadNotice?: Notice;
  private generation = 0;
  private joining = false;

  async onload(): Promise<void> {
    this.settings = await loadSettings(this);
    await this.saveSettings();
    this.store = new StateStore(this.app, this.manifest.dir!);
    this.auth = new AtprotoAuth();
    this.auth.onSignedOut = did => {
      if (did !== this.settings.did) return;
      void this.stopEngine().catch(error => this.showError(error));
      this.setStatus('signed-out');
      new Notice('ATProto Sync: signed out, reconnect in settings');
    };
    this.auth.onSessionStored = did => {
      if (did === this.settings.did && this.status === 'signed-out') void this.startEngine().catch(error => this.showError(error));
    };
    this.registerObsidianProtocolHandler(PROTOCOL_ACTION, p => { void this.auth.handleCallback(p); });
    this.registerObsidianProtocolHandler(SETUP_ACTION, p => {
      if (this.joining) return;
      this.joining = true;
      void joinFromLink(this, p).catch(error => this.showError(error)).finally(() => { this.joining = false; });
    });
    if (!Platform.isMobile) {
      this.statusBar = this.addStatusBarItem();
      this.statusBar.addEventListener('click', () => this.engine?.requestSync('manual'));
    }
    this.setStatus('disabled');
    this.addRibbonIcon('refresh-cw', 'Sync now', () => this.syncNow());
    this.addSettingTab(new SyncSettingsTab(this.app, this));
    this.addCommand({ id: 'sync-now', name: 'Sync now', callback: () => this.syncNow() });
    this.addCommand({ id: 'toggle-auto-sync', name: 'Toggle automatic sync', callback: () => {
      this.settings.autoSync = !this.settings.autoSync;
      void this.saveSettings().catch(error => this.showError(error));
      new Notice(`Automatic sync ${this.settings.autoSync ? 'enabled' : 'disabled'}`);
    } });
    this.addCommand({ id: 'setup-device', name: 'Set up another device', callback: () => this.showSetupCode() });
    this.addCommand({ id: 'delete-remote-vault', name: 'Delete remote vault', callback: () => { void this.deleteRemoteVault().catch(error => this.showError(error)); } });
    this.addCommand({ id: 'share-file', name: 'Share active file publicly', callback: () => {
      void (async () => {
        const file = this.app.workspace.getActiveFile();
        if (!file) { new Notice('No active file'); return; }
        if (!this.settings.did) { new Notice('Connect an account before sharing'); return; }
        const selected = await new ShareModal(this.app, file, shareClosure(this.app, file)).openResult();
        if (selected) await shareFiles(this, file, selected);
      })().catch(error => this.showError(error));
    } });
    this.addCommand({ id: 'unshare-file', name: 'Unshare active file', callback: () => {
      const file = this.app.workspace.getActiveFile();
      if (!file) { new Notice('No active file'); return; }
      void unshareFile(this, file.path).catch(error => this.showError(error));
    } });
    this.app.workspace.onLayoutReady(() => { void this.startEngine().catch(error => this.showError(error)); });
  }

  async saveSettings(): Promise<void> { await this.saveData(this.settings); }
  showError(error: unknown): void { console.error('ATProto Sync', error); new Notice(`ATProto Sync: ${error instanceof Error ? error.message : String(error)}`); }
  showSetupCode(): void {
    try { new SetupCodeModal(this.app, currentSetupUrl(this)).open(); }
    catch (error) { this.showError(error); }
  }
  copySetupLink(): void {
    try { copySetupLink(currentSetupUrl(this)); }
    catch (error) { this.showError(error); }
  }
  syncNow(): void {
    if (this.engine) this.engine.requestSync('manual');
    else if (this.status === 'signed-out') new Notice('ATProto Sync: signed out, reconnect in settings');
    else new Notice('ATProto Sync: set up or unlock a vault first');
  }
  get statusText(): string {
    return this.progress ? `⟳ ${this.progress.phase} ${this.progress.done}/${this.progress.total}` : STATUS_LABELS[this.status];
  }
  setStatus(status: SyncStatus, detail = '', progress?: SyncProgress): void {
    this.status = status; this.statusDetail = detail; this.progress = progress;
    if (status === 'idle') this.lastSync = detail || new Date().toLocaleString();
    this.statusBar?.setText(this.statusText);
    if (this.statusBar) this.statusBar.title = detail;
    if (status !== 'syncing') this.hideProgressNotice();
    else if (Platform.isMobile && progress && progress.total >= MOBILE_NOTICE_MIN_FILES) {
      this.progressNotice ??= new Notice('', 0);
      this.progressNotice.setMessage(`ATProto Sync: ${this.statusText}`);
    }
    this.onStatusChange?.();
  }
  private hideProgressNotice(): void {
    this.progressNotice?.hide();
    this.progressNotice = undefined;
  }
  private promptReload(): void {
    this.reloadNotice?.hide();
    this.reloadNotice = new Notice(createFragment(el => {
      el.createDiv({ text: 'Settings or plugins from another device were applied. Reload Obsidian to use them.' });
      el.createEl('button', { text: 'Reload' }).addEventListener('click', () => { void this.reload().catch(error => this.showError(error)); });
    }), 0);
  }
  private async reload(): Promise<void> {
    const saves: Promise<void>[] = [];
    this.app.workspace.iterateAllLeaves(leaf => { if (leaf.view instanceof TextFileView) saves.push(leaf.view.save()); });
    await Promise.all(saves);
    await this.stopEngine();
    window.location.reload();
  }
  async stopEngine(): Promise<void> {
    this.generation++;
    const engine = this.engine; this.engine = undefined;
    this.hideProgressNotice();
    if (engine) await engine.stopAndWait();
  }
  async startEngine(): Promise<void> {
    await this.stopEngine();
    const generation = this.generation;
    const { did, vault } = this.settings;
    if (!did || !vault) { this.setStatus('disabled'); return; }
    let key: Uint8Array | null = null;
    if (vault.encrypted) {
      const secret = this.app.secretStorage.getSecret(secretId(vault.skey));
      if (!secret) { this.setStatus('paused', 'Vault key missing: unlock in settings'); return; }
      try { key = fromBase64(secret); } catch { this.setStatus('paused', 'Invalid vault key: unlock in settings'); return; }
      if (key.length !== 32) { this.setStatus('paused', 'Invalid vault key: unlock in settings'); return; }
    }
    if (generation !== this.generation) return;
    const engine = new SyncEngine({
      app: this.app, getSettings: () => this.settings,
      getRemote: async () => new RemoteVault(await this.auth.getClient(did), did, vault.skey),
      codec: createCodec(key), store: this.store, baseCache: new BaseCache(this.app, this.manifest.dir!),
      config: new ConfigFiles(this.app, this.manifest.dir!), onConfigApplied: () => this.promptReload(),
      configScope: { configDir: this.app.vault.configDir, pluginId: this.manifest.id, pluginFolder: this.manifest.dir!.split('/').pop()! },
      onStatus: (status, detail, progress) => { if (this.engine === engine) this.setStatus(status, detail, progress); },
      confirm: async message => (await new ConfirmModal(this.app, message).openResult()) === true,
    });
    this.engine = engine;
    engine.start(); engine.requestSync('startup');
  }
  async leaveVault(): Promise<void> {
    const vault = this.settings.vault;
    await this.stopEngine();
    await this.store.clear();
    if (vault?.encrypted) this.app.secretStorage.setSecret(secretId(vault.skey), '');
    this.settings.vault = undefined;
    // Another vault must not replace this device's settings without asking again.
    this.settings.configSync = { ...DEFAULT_SETTINGS.configSync };
    await this.saveSettings();
    this.setStatus('disabled');
  }
  async deleteRemoteVault(): Promise<void> {
    const { did, vault } = this.settings;
    if (!did || !vault) { new Notice('No remote vault is connected'); return; }
    if (!await new ConfirmModal(this.app, `Delete remote vault “${vault.name}” and all its remote contents? This cannot be undone.`).openResult()) return;
    await this.stopEngine();
    try { await deleteVault(await this.auth.getClient(did), vault.skey); }
    catch (error) { await this.startEngine(); throw error; }
    await this.leaveVault();
    new Notice('Remote vault deleted');
  }
  onunload(): void {
    this.reloadNotice?.hide();
    void this.stopEngine().then(() => this.auth.dispose()).catch(error => console.error('ATProto Sync shutdown', error));
  }
}
