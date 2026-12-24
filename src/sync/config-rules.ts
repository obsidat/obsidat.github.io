import { isPortable } from './rules';

export type ConfigCategory = 'core' | 'appearance';

/** Device-specific, obsolete, or able to enable community plugins. */
const NEVER_SYNCED: Record<string, true> = {
  'workspace.json': true, 'workspace-mobile.json': true, 'core-plugins-migration.json': true,
  'sync.json': true, 'community-plugins.json': true,
};
// Lowercase only, no dots or `~`: rejects Syncthing conflict copies, and spellings such as
// `Community-Plugins.json` or `COMMUN~1.JSON` that some file systems resolve to a file we refuse to sync.
const CORE_FILE = /^[a-z0-9-]+\.json$/;
const REFUSED_NAME = /~|\.sync-conflict-|^\./;

export function isConfigPath(path: string, configDir: string): boolean {
  return path.startsWith(`${configDir}/`);
}

/** The category that syncs a config file, or null if it must never sync. Anything not listed here is refused. */
export function configCategory(path: string, configDir: string): ConfigCategory | null {
  if (!isConfigPath(path, configDir)) return null;
  const parts = path.slice(configDir.length + 1).split('/');
  const [first, name, file] = parts;
  if (parts.length === 1) {
    if (!CORE_FILE.test(first) || NEVER_SYNCED[first]) return null;
    return first === 'appearance.json' ? 'appearance' : 'core';
  }
  if (!isPortable(name) || REFUSED_NAME.test(name)) return null;
  if (first === 'snippets' && parts.length === 2 && name.endsWith('.css')) return 'appearance';
  if (first === 'themes' && parts.length === 3 && (file === 'manifest.json' || file === 'theme.css')) return 'appearance';
  return null;
}
