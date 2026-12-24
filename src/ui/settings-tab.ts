import { Notice, PluginSettingTab, Setting, type App } from 'obsidian';
import type AtprotoSyncPlugin from '../main';
import { secretId } from '../settings';
import { createVault, listVaults, type RemoteVaultInfo } from '../remote';
import { toBase64 } from '../sync/bytes';
import { generateVaultKey, unwrapVaultKey, wrapVaultKey, WrongPassphraseError } from '../sync/codec';
import { NEEDS_ENCRYPTION, type ConfigCategory } from '../sync/config-rules';
import { ConfirmModal, CreateVaultModal, PassphraseModal, PickVaultModal } from './connect';
import { unshareFile } from '../share/share';

interface ConfigToggle { id: ConfigCategory; name: string; desc: string; warning?: string }
const CONFIG_TOGGLES: ConfigToggle[] = [
  { id: 'core', name: 'App settings', desc: 'Editor and file settings, hotkeys, and core plugins with their settings.' },
  { id: 'appearance', name: 'Appearance', desc: 'Appearance settings, themes and CSS snippets.' },
  { id: 'plugins', name: 'Community plugins', desc: 'Installed plugins and which of them are enabled.',
    warning: 'Plugins installed on your other devices will also run on this one after a reload.' },
  { id: 'pluginData', name: 'Community plugin settings', desc: 'Can include API keys, which every device joined to this vault receives.',
    warning: 'Plugin settings can include API keys, which every device joined to this vault receives.' },
];

export class SyncSettingsTab extends PluginSettingTab {
  constructor(app: App, private readonly plugin: AtprotoSyncPlugin) { super(app, plugin); }
  private run(action: () => Promise<void>): void {
    void action().then(() => this.display()).catch(error => { this.plugin.showError(error); this.display(); });
  }
  private async unlock(vault: RemoteVaultInfo): Promise<boolean> {
    if (!vault.encryption) return true;
    const passphrase = await new PassphraseModal(this.app, `Unlock ${vault.name}`).openResult();
    if (passphrase === null) return false;
    try {
      const key = await unwrapVaultKey(vault.encryption, passphrase);
      this.app.secretStorage.setSecret(secretId(vault.skey), toBase64(key));
      return true;
    } catch (error) {
      if (error instanceof WrongPassphraseError) { new Notice('Wrong passphrase'); return false; }
      throw error;
    }
  }
  private async setup(): Promise<void> {
    const did = this.plugin.settings.did;
    if (!did) return;
    const client = await this.plugin.auth.getClient(did);
    const vaults = await listVaults(client);
    let chosen: RemoteVaultInfo | 'create' | null = vaults.length ? await new PickVaultModal(this.app, vaults).openResult() : 'create';
    if (!chosen) return;
    if (chosen === 'create') {
      const input = await new CreateVaultModal(this.app, this.app.vault.getName()).openResult();
      if (!input) return;
      const key = input.passphrase ? generateVaultKey() : null;
      chosen = await createVault(client, input.name, key && input.passphrase ? await wrapVaultKey(key, input.passphrase) : undefined);
      if (key) this.app.secretStorage.setSecret(secretId(chosen.skey), toBase64(key));
    } else if (!await this.unlock(chosen)) return;
    this.plugin.settings.vault = { skey: chosen.skey, name: chosen.name, encrypted: !!chosen.encryption };
    await this.plugin.saveSettings();
    await this.plugin.startEngine();
  }
  private async connect(handle: string): Promise<void> {
    if (!handle.trim()) throw new Error('Enter your handle');
    const p = this.plugin, s = p.settings;
    const { did } = await p.auth.signIn(handle.trim());
    if (s.did && s.did !== did) await p.leaveVault();
    s.did = did; s.handle = handle.trim(); await p.saveSettings(); await p.startEngine();
  }
  private async setConfigSync({ id, name, warning }: ConfigToggle, enabled: boolean): Promise<void> {
    const message = `Sync “${name}” on this device? Where the vault already has a version of a file, it replaces the one on this device. Replaced files are backed up in the config-backup folder of this plugin. Everything else is uploaded.`;
    if (enabled && !await new ConfirmModal(this.app, warning ? `${message} ${warning}` : message).openResult()) return;
    this.plugin.settings.configSync[id] = enabled;
    await this.plugin.saveSettings();
    if (enabled) this.plugin.engine?.joinConfig(id);
  }
  hide(): void {
    this.plugin.onStatusChange = undefined;
    super.hide();
  }
  display(): void {
    const { containerEl } = this; containerEl.empty();
    const p = this.plugin, s = p.settings;
    const signedOut = p.status === 'signed-out';
    new Setting(containerEl).setName('Account').setHeading();
    if (!s.did || signedOut) {
      let handle = s.handle ?? '';
      new Setting(containerEl).setName('Handle').addText(t => t.setPlaceholder('you.example.com').setValue(handle).onChange(v => { handle = v; }))
        .addButton(b => b.setButtonText('Connect').setCta().onClick(() => this.run(() => this.connect(handle))));
    } else {
      new Setting(containerEl).setName(s.handle || 'Connected').setDesc(s.did)
        .addButton(b => b.setButtonText('Sign out').onClick(() => this.run(async () => {
          const did = s.did!; await p.leaveVault();
          s.did = undefined; s.handle = undefined; await p.saveSettings();
          await p.auth.signOut(did);
        })));
    }
    if (s.did) {
      new Setting(containerEl).setName('Vault').setHeading();
      if (!s.vault) new Setting(containerEl).setName('Vault setup').addButton(b => b.setButtonText('Set up vault').onClick(() => this.run(() => this.setup())));
      else {
        const vault = s.vault;
        new Setting(containerEl).setName(vault.name).setDesc(`${vault.skey} · ${vault.encrypted ? 'Encrypted' : 'Not encrypted'}`)
          .addButton(b => b.setButtonText('Sync now').onClick(() => p.syncNow()));
        if (vault.encrypted) {
          containerEl.createEl('p', { text: 'Merge-base cache is stored as plaintext on this device, including for encrypted vaults.' });
          if (!this.app.secretStorage.getSecret(secretId(vault.skey))) new Setting(containerEl).setName('Vault key missing')
            .addButton(b => b.setButtonText('Unlock').onClick(() => this.run(async () => {
              const info = (await listVaults(await p.auth.getClient(s.did!))).find(v => v.skey === vault.skey);
              if (!info?.encryption) throw new Error('Encrypted vault manifest not found');
              if (await this.unlock(info)) await p.startEngine();
            })));
        }
        new Setting(containerEl).setName('Leave vault').setDesc('The remote vault is not deleted.')
          .addButton(b => b.setButtonText('Leave').onClick(() => this.run(() => p.leaveVault())));
        new Setting(containerEl).setName('Delete remote vault').addButton(b => b.setButtonText('Delete').setWarning().onClick(() => this.run(() => p.deleteRemoteVault())));
      }
    }
    new Setting(containerEl).setName('Sync').setHeading();
    const status = new Setting(containerEl);
    const bar = status.controlEl.createEl('progress');
    const lastSync = new Setting(containerEl).setName('Last sync');
    const updateStatus = () => {
      status.setName(p.statusText).setDesc(p.statusDetail);
      bar.toggle(!!p.progress);
      if (p.progress) { bar.max = p.progress.total; bar.value = p.progress.done; }
      lastSync.setDesc(p.lastSync);
    };
    updateStatus();
    p.onStatusChange = () => {
      // The account section depends on being signed in, so it needs a full redraw.
      if ((p.status === 'signed-out') !== signedOut) this.display();
      else updateStatus();
    };
    new Setting(containerEl).setName('Automatic sync').addToggle(t => t.setValue(s.autoSync).onChange(v => { s.autoSync = v; this.run(() => p.saveSettings()); }));
    new Setting(containerEl).setName('Poll interval (seconds)').addSlider(t => t.setLimits(10, 300, 10).setValue(s.pollIntervalSec).setDynamicTooltip().onChange(v => { s.pollIntervalSec = v; p.engine?.restartTimers(); this.run(() => p.saveSettings()); }));
    new Setting(containerEl).setName('Excluded folders').setDesc('One folder per line').addTextArea(t => t.setValue(s.excludedFolders.join('\n')).onChange(v => { s.excludedFolders = v.split('\n').map(x => x.trim()).filter(Boolean); void p.saveSettings().catch(e => p.showError(e)); }));
    new Setting(containerEl).setName('Maximum file size (MB)').addText(t => { t.inputEl.type = 'number'; t.inputEl.min = '1'; t.setValue(String(s.maxFileSizeMB)).onChange(v => { const n = Number(v); if (Number.isFinite(n) && n > 0) { s.maxFileSizeMB = n; void p.saveSettings().catch(e => p.showError(e)); } }); });
    new Setting(containerEl).setName('Device name').addText(t => t.setValue(s.deviceName).onChange(v => { s.deviceName = v; void p.saveSettings().catch(e => p.showError(e)); }));
    if (s.vault) {
      new Setting(containerEl).setName('Obsidian settings').setHeading()
        .setDesc('These choices apply to this device only. Workspace layout and this plugin are never synced.');
      for (const toggle of CONFIG_TOGGLES) {
        const blocked = NEEDS_ENCRYPTION[toggle.id] && !s.vault.encrypted;
        new Setting(containerEl).setName(toggle.name).setDesc(blocked ? `${toggle.desc} Requires an encrypted vault.` : toggle.desc)
          .addToggle(t => t.setValue(s.configSync[toggle.id] && !blocked).setDisabled(blocked).onChange(v => this.run(() => this.setConfigSync(toggle, v))));
      }
      if (s.vault.encrypted) new Setting(containerEl).setName('Plugins not synced on this device').setDesc('One plugin folder name per line. Covers both the plugin and its settings.')
        .addTextArea(t => t.setValue(s.excludedPlugins.join('\n')).onChange(v => { s.excludedPlugins = v.split('\n').map(x => x.trim()).filter(Boolean); void p.saveSettings().catch(e => p.showError(e)); }));
    }
    new Setting(containerEl).setName('Sharing').setHeading();
    for (const [path, share] of Object.entries(s.shares)) new Setting(containerEl).setName(path).setDesc(share.uri)
      .addButton(b => b.setButtonText('Copy link').onClick(() => { void navigator.clipboard.writeText(share.uri).catch(e => p.showError(e)); }))
      .addButton(b => b.setButtonText('Unshare').onClick(() => this.run(() => unshareFile(p, path))));
  }
}
