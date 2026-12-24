import { Modal, Setting, type App, type TFile } from 'obsidian';

export class ShareModal extends Modal {
  private resolveResult?: (files: TFile[] | null) => void;
  constructor(app: App, private readonly root: TFile, private readonly files: TFile[]) { super(app); }
  openResult(): Promise<TFile[] | null> { return new Promise(resolve => { this.resolveResult = resolve; this.open(); }); }
  onOpen(): void {
    this.titleEl.setText('Share files publicly');
    this.contentEl.createEl('p', { text: 'These files will be PUBLICLY visible on the AT Protocol. Unchecked files will not be published.' });
    const selected = new Set(this.files.map(file => file.path));
    for (const file of this.files) new Setting(this.contentEl).setName(file.path).addToggle(toggle => {
      toggle.setValue(true).setDisabled(file.path === this.root.path).onChange(value => { if (value) selected.add(file.path); else selected.delete(file.path); });
    });
    new Setting(this.contentEl).addButton(button => button.setButtonText('Publish publicly').setWarning().onClick(() => {
      this.resolveResult?.(this.files.filter(file => selected.has(file.path))); this.resolveResult = undefined; this.close();
    })).addButton(button => button.setButtonText('Cancel').onClick(() => this.close()));
  }
  onClose(): void { this.resolveResult?.(null); this.resolveResult = undefined; this.contentEl.empty(); }
}
