import type { App, TFile } from 'obsidian';

export function shareClosure(app: App, root: TFile): TFile[] {
  const files = [root], seen = new Set([root.path]);
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    if (file.extension.toLowerCase() !== 'md') continue;
    for (const path of Object.keys(app.metadataCache.resolvedLinks[file.path] ?? {})) {
      const target = app.vault.getFileByPath(path);
      if (target && !seen.has(target.path)) { seen.add(target.path); files.push(target); }
    }
  }
  return files;
}
