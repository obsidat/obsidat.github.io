import { describe, expect, it } from 'vitest';
import { configCategory } from './config-rules';

const category = (path: string) => configCategory(`.obsidian/${path}`, '.obsidian');

describe('configCategory', () => {
  it.each(['app.json', 'hotkeys.json', 'core-plugins.json', 'daily-notes.json'])('syncs %s as app settings', path => expect(category(path)).toBe('core'));
  it.each(['appearance.json', 'snippets/My tweaks.css', 'themes/Obsidian Nord/theme.css', 'themes/Minimal/manifest.json'])('syncs %s as appearance', path => expect(category(path)).toBe('appearance'));

  it.each([
    'workspace.json', 'workspace-mobile.json', 'sync.json', 'core-plugins-migration.json',
    'community-plugins.json', 'Community-Plugins.json', 'COMMUN~1.JSON', 'commun~1.json',
    'plugins/x/main.js', 'Plugins/x/main.js', 'plugins/x/data.json', 'plugins/atproto-obsidian-sync/sync-state.json',
    'app.sync-conflict-20260326-204500-FFBMMBT.json', 'snippets/a.sync-conflict-20260326-204500-FFBMMBT.css',
    'themes/Minimal/node_modules/x/theme.css', 'themes/Minimal/extra.js', 'themes/../theme.css', 'snippets/a?.css', 'snippets/nested/a.css',
    'icons/a.svg', '',
  ])('refuses %j', path => expect(category(path)).toBeNull());

  it('only covers the config folder of this device', () => {
    expect(configCategory('.obsidian-mobile/app.json', '.obsidian')).toBeNull();
    expect(configCategory('.obsidian-mobile/app.json', '.obsidian-mobile')).toBe('core');
    expect(configCategory('notes/app.json', '.obsidian')).toBeNull();
  });
});
