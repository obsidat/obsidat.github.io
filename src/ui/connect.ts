import { Modal, Notice, Setting, type App } from 'obsidian';
import { encode } from 'uqr';
import type { RemoteVaultInfo } from '../remote';
import { NEEDS_ENCRYPTION, type ConfigCategory } from '../sync/config-rules';
import { CONFIG_TOGGLES } from './config-toggles';

abstract class ResultModal<T> extends Modal {
  private resolveResult?: (value: T | null) => void;
  openResult(): Promise<T | null> {
    return new Promise(resolve => { this.resolveResult = resolve; this.open(); });
  }
  protected finish(value: T): void { this.resolveResult?.(value); this.resolveResult = undefined; this.close(); }
  onClose(): void { this.resolveResult?.(null); this.resolveResult = undefined; this.contentEl.empty(); }
}

export class CreateVaultModal extends ResultModal<{ name: string; passphrase?: string }> {
  constructor(app: App, private readonly defaultName: string) { super(app); }
  onOpen(): void {
    this.titleEl.setText('Create vault');
    let name = this.defaultName, encrypted = false, passphrase = '', confirm = '';
    new Setting(this.contentEl).setName('Vault name').addText(t => t.setValue(name).onChange(v => { name = v; }));
    const warning = this.contentEl.createEl('p', { text: 'Without encryption your PDS host can read your notes. With encryption, losing the passphrase loses the vault. Encrypted vault merge-base cache is stored as plaintext locally.' });
    new Setting(this.contentEl).setName('Encrypt vault contents (optional)').addToggle(t => t.onChange(v => { encrypted = v; passwords.style.display = v ? '' : 'none'; }));
    const passwords = this.contentEl.createDiv(); passwords.style.display = 'none';
    new Setting(passwords).setName('Passphrase').addText(t => { t.inputEl.type = 'password'; t.onChange(v => { passphrase = v; }); });
    new Setting(passwords).setName('Confirm passphrase').addText(t => { t.inputEl.type = 'password'; t.onChange(v => { confirm = v; }); });
    warning.addClass('setting-item-description');
    new Setting(this.contentEl).addButton(b => b.setButtonText('Create').setCta().onClick(() => {
      if (!name.trim()) { new Notice('Enter a vault name'); return; }
      if (encrypted && (passphrase.length < 8 || passphrase !== confirm)) { new Notice('Passphrases must match and contain at least 8 characters'); return; }
      this.finish({ name: name.trim(), ...(encrypted ? { passphrase } : {}) });
    })).addButton(b => b.setButtonText('Cancel').onClick(() => this.close()));
  }
}

export class PickVaultModal extends ResultModal<RemoteVaultInfo | 'create'> {
  constructor(app: App, private readonly vaults: RemoteVaultInfo[]) { super(app); }
  onOpen(): void {
    this.titleEl.setText('Choose a vault');
    for (const vault of this.vaults) new Setting(this.contentEl).setName(vault.name)
      .setDesc(`${vault.encryption ? 'Encrypted · ' : ''}${new Date(vault.createdAt).toLocaleDateString()}`)
      .addButton(b => b.setButtonText('Select').onClick(() => this.finish(vault)));
    new Setting(this.contentEl).addButton(b => b.setButtonText('Create new vault').onClick(() => this.finish('create')))
      .addButton(b => b.setButtonText('Cancel').onClick(() => this.close()));
  }
}

export class PassphraseModal extends ResultModal<string> {
  constructor(app: App, private readonly title: string) { super(app); }
  onOpen(): void {
    this.titleEl.setText(this.title); let value = '';
    new Setting(this.contentEl).setName('Passphrase').addText(t => { t.inputEl.type = 'password'; t.onChange(v => { value = v; }); });
    new Setting(this.contentEl).addButton(b => b.setButtonText('Unlock').setCta().onClick(() => this.finish(value)))
      .addButton(b => b.setButtonText('Cancel').onClick(() => this.close()));
  }
}

export interface JoinVaultDetails {
  account: string;
  localVault: string;
  localFiles: number;
  encrypted: boolean;
  config: ConfigCategory[];
}

export class JoinVaultModal extends ResultModal<ConfigCategory[]> {
  constructor(app: App, private readonly details: JoinVaultDetails) { super(app); }
  onOpen(): void {
    const { account, localVault, localFiles, encrypted, config } = this.details;
    const chosen = new Set(config);
    this.titleEl.setText('Set up this device');
    this.contentEl.createEl('p', { text: `Sync the vault “${localVault}” on this device with the account ${account}. You will be asked to sign in.` });
    if (localFiles) this.contentEl.createEl('p', { cls: 'mod-warning', text: `“${localVault}” already contains ${localFiles} files. They will be combined with the synced vault on all your devices. To avoid that, cancel and open an empty vault first.` });
    this.contentEl.createEl('p', { text: 'Your notes always sync. Choose which settings to copy from your other devices. They replace the ones in this vault.' });
    for (const { id, name, desc } of CONFIG_TOGGLES) {
      if (NEEDS_ENCRYPTION[id] && !encrypted) continue;
      new Setting(this.contentEl).setName(name).setDesc(desc)
        .addToggle(t => t.setValue(chosen.has(id)).onChange(v => { if (v) chosen.add(id); else chosen.delete(id); }));
    }
    new Setting(this.contentEl).addButton(b => b.setButtonText('Continue').setCta().onClick(() => this.finish([...chosen])))
      .addButton(b => b.setButtonText('Cancel').onClick(() => this.close()));
  }
}

export function copySetupLink(url: string): void {
  void navigator.clipboard.writeText(url).then(
    () => new Notice('Setup link copied. Keep it private: it can unlock your vault.'),
    () => new Notice('Could not copy the link'),
  );
}

export class SetupCodeModal extends Modal {
  constructor(app: App, private readonly url: string) { super(app); }
  onOpen(): void {
    this.titleEl.setText('Set up another device');
    new Setting(this.contentEl).setName('Computer').setDesc('Copy the link, open it in a browser on the other computer and follow the steps.')
      .addButton(b => b.setButtonText('Copy link').setCta().onClick(() => copySetupLink(this.url)));
    new Setting(this.contentEl).setName('Phone or tablet').setDesc('Scan this code with its camera and follow the steps.');
    const { size, data } = encode(this.url, { border: 4 });
    const svg = this.contentEl.createSvg('svg', { cls: 'atproto-sync-qr', attr: { viewBox: `0 0 ${size} ${size}`, role: 'img', 'aria-label': 'Setup code' } });
    const path = data.flatMap((row, y) => row.flatMap((dark, x) => dark ? [`M${x} ${y}h1v1h-1z`] : [])).join('');
    svg.createSvg('path', { attr: { d: path } });
    this.contentEl.createEl('p', { cls: 'mod-warning', text: 'Keep the link and code private. For an encrypted vault they contain the key, so together with access to your account they are enough to read your notes.' });
    new Setting(this.contentEl).addButton(b => b.setButtonText('Done').onClick(() => this.close()));
  }
  onClose(): void { this.contentEl.empty(); }
}

export class ConfirmModal extends ResultModal<boolean> {
  constructor(app: App, private readonly message: string) { super(app); }
  onOpen(): void {
    this.titleEl.setText('Confirm'); this.contentEl.createEl('p', { text: this.message });
    new Setting(this.contentEl).addButton(b => b.setButtonText('Apply').setWarning().onClick(() => this.finish(true)))
      .addButton(b => b.setButtonText('Cancel').onClick(() => this.finish(false)));
  }
}
