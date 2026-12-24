import { Modal, Notice, Setting, type App } from 'obsidian';
import type { RemoteVaultInfo } from '../remote';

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

export class ConfirmModal extends ResultModal<boolean> {
  constructor(app: App, private readonly message: string) { super(app); }
  onOpen(): void {
    this.titleEl.setText('Confirm'); this.contentEl.createEl('p', { text: this.message });
    new Setting(this.contentEl).addButton(b => b.setButtonText('Apply').setWarning().onClick(() => this.finish(true)))
      .addButton(b => b.setButtonText('Cancel').onClick(() => this.finish(false)));
  }
}
