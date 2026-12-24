import { describe, expect, it } from 'vitest';
import { configCategory, configUnit, pluginOf } from './config-rules';

const scope = { configDir: '.obsidian', pluginId: 'atproto-obsidian-sync', pluginFolder: 'dev-folder' };
const category = (path: string) => configCategory(`.obsidian/${path}`, scope);

describe('configCategory', () => {
  it.each([
    ['app.json', 'core'], ['hotkeys.json', 'core'], ['core-plugins.json', 'core'], ['daily-notes.json', 'core'],
    ['appearance.json', 'appearance'], ['snippets/My tweaks.css', 'appearance'],
    ['themes/Obsidian Nord/theme.css', 'appearance'], ['themes/Minimal/manifest.json', 'appearance'],
    ['community-plugins.json', 'plugins'], ['plugins/x/main.js', 'plugins'], ['plugins/x/manifest.json', 'plugins'],
    ['plugins/x/styles.css', 'plugins'], ['plugins/x/data.json', 'pluginData'],
  ])('puts %s in %s', (path, expected) => expect(category(path)).toBe(expected));

  it.each([
    'workspace.json', 'workspace-mobile.json', 'sync.json', 'core-plugins-migration.json',
    'Community-Plugins.json', 'COMMUN~1.JSON', 'commun~1.json',
    'Plugins/x/main.js', 'plugins/x/package.json', 'plugins/x/constructor', 'plugins/x/node_modules/y/main.js', 'plugins/main.js',
    'plugins/ATPROT~1/data.json', 'plugins/../main.js',
    'plugins/atproto-obsidian-sync/main.js', 'plugins/Atproto-Obsidian-Sync/data.json', 'plugins/dev-folder/data.json',
    'plugins/atproto-obsidian-sync/sync-state.json',
    'app.sync-conflict-20260326-204500-FFBMMBT.json', 'snippets/a.sync-conflict-20260326-204500-FFBMMBT.css',
    'themes/Minimal/node_modules/x/theme.css', 'themes/Minimal/extra.js', 'themes/../theme.css', 'snippets/a?.css', 'snippets/nested/a.css',
    'icons/a.svg', '',
  ])('refuses %j', path => expect(category(path)).toBeNull());

  it('only covers the config folder of this device', () => {
    expect(configCategory('.obsidian-mobile/app.json', scope)).toBeNull();
    expect(configCategory('.obsidian-mobile/app.json', { ...scope, configDir: '.obsidian-mobile' })).toBe('core');
    expect(configCategory('notes/app.json', scope)).toBeNull();
  });
});

it('groups plugin code and themes by folder, but not settings', () => {
  expect(configUnit('.obsidian/plugins/x/main.js', scope)).toBe('.obsidian/plugins/x');
  expect(configUnit('.obsidian/themes/Nord/theme.css', scope)).toBe('.obsidian/themes/Nord');
  expect(configUnit('.obsidian/plugins/x/data.json', scope)).toBe('.obsidian/plugins/x/data.json');
  expect(configUnit('.obsidian/app.json', scope)).toBe('.obsidian/app.json');
  expect(configUnit('notes/a/b.md', scope)).toBeNull();
  expect(pluginOf('.obsidian/plugins/x/data.json', scope)).toBe('x');
  expect(pluginOf('.obsidian/community-plugins.json', scope)).toBeNull();
});
