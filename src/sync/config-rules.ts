import { isPortable } from './rules';

export type ConfigCategory = 'core' | 'appearance' | 'plugins' | 'pluginData';

/** Without encryption the PDS host could supply plugin code to run here, and read API keys from plugin settings. */
export const NEEDS_ENCRYPTION: Record<ConfigCategory, boolean> = { core: false, appearance: false, plugins: true, pluginData: true };

export interface ConfigScope {
  configDir: string;
  /** This plugin, whose folder holds per-device state and must never sync. The folder may not match the id. */
  pluginId: string;
  pluginFolder: string;
}

/** Device-specific or obsolete. */
const NEVER_SYNCED: Record<string, true> = {
  'workspace.json': true, 'workspace-mobile.json': true, 'core-plugins-migration.json': true, 'sync.json': true,
};
// Lowercase only, no dots or `~`: rejects Syncthing conflict copies, and spellings such as
// `Community-Plugins.json` or `COMMUN~1.JSON` that some file systems resolve to a file in another category.
const TOP_LEVEL_FILE = /^[a-z0-9-]+\.json$/;
const REFUSED_NAME = /~|\.sync-conflict-|^\./;

export function isConfigPath(path: string, scope: ConfigScope): boolean {
  return path.startsWith(`${scope.configDir}/`);
}

/** The category that syncs a config file, or null if it must never sync. Anything not listed here is refused. */
export function configCategory(path: string, scope: ConfigScope): ConfigCategory | null {
  if (!isConfigPath(path, scope)) return null;
  const parts = path.slice(scope.configDir.length + 1).split('/');
  const [first, name, file] = parts;
  if (parts.length === 1) {
    if (!TOP_LEVEL_FILE.test(first) || NEVER_SYNCED[first]) return null;
    if (first === 'community-plugins.json') return 'plugins';
    return first === 'appearance.json' ? 'appearance' : 'core';
  }
  if (!isPortable(name) || REFUSED_NAME.test(name)) return null;
  if (first === 'snippets' && parts.length === 2 && name.endsWith('.css')) return 'appearance';
  if (parts.length !== 3) return null;
  if (first === 'themes' && (file === 'manifest.json' || file === 'theme.css')) return 'appearance';
  if (first === 'plugins') {
    const folder = name.toLowerCase();
    if (folder === scope.pluginId.toLowerCase() || folder === scope.pluginFolder.toLowerCase()) return null;
    if (file === 'data.json') return 'pluginData';
    if (file === 'manifest.json' || file === 'main.js' || file === 'styles.css') return 'plugins';
  }
  return null;
}

/** The folder name of the plugin a file belongs to. */
export function pluginOf(path: string, scope: ConfigScope): string | null {
  const [first, name, file] = isConfigPath(path, scope) ? path.slice(scope.configDir.length + 1).split('/') : [];
  return first === 'plugins' && file ? name : null;
}

/**
 * Files that are only valid together share a unit: the folder of a theme or of a plugin's code.
 * Other config files, including plugin settings, are their own unit. Null for notes.
 */
export function configUnit(path: string, scope: ConfigScope): string | null {
  if (!isConfigPath(path, scope)) return null;
  const parts = path.slice(scope.configDir.length + 1).split('/');
  return parts.length === 3 && parts[2] !== 'data.json' ? path.slice(0, path.lastIndexOf('/')) : path;
}
