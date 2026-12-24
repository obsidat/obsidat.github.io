import { Platform, type Plugin } from 'obsidian';
import { toBase32Lower } from './sync/bytes';
import type { ConfigCategory } from './sync/config-rules';

export function secretId(skey: string): string { return `obsidat-vault-key-${skey}`; }

export interface Settings {
  handle?: string;
  did?: string;
  vault?: { skey: string; name: string; encrypted: boolean };
  autoSync: boolean;
  pollIntervalSec: number;
  excludedFolders: string[];
  maxFileSizeMB: number;
  deviceId: string;
  deviceName: string;
  shares: Record<string, { rkey: string; uri: string }>;
  configSync: Record<ConfigCategory, boolean>;
  /** Folder names of community plugins this device does not sync. */
  excludedPlugins: string[];
}

export const DEFAULT_SETTINGS: Settings = {
  autoSync: true, pollIntervalSec: 30, excludedFolders: [], maxFileSizeMB: 50,
  deviceId: '', deviceName: Platform.isMobile ? 'mobile' : 'desktop', shares: {},
  configSync: { core: false, appearance: false, plugins: false, pluginData: false }, excludedPlugins: [],
};

export async function loadSettings(plugin: Plugin): Promise<Settings> {
  const saved = await plugin.loadData() as Partial<Settings> | null;
  const settings = { ...DEFAULT_SETTINGS, ...saved, configSync: { ...DEFAULT_SETTINGS.configSync, ...saved?.configSync } };
  if (!settings.deviceId) settings.deviceId = toBase32Lower(crypto.getRandomValues(new Uint8Array(5)));
  settings.pollIntervalSec = Math.max(10, Math.min(300, settings.pollIntervalSec || 30));
  settings.excludedFolders = Array.isArray(settings.excludedFolders) ? settings.excludedFolders : [];
  settings.shares = settings.shares || {};
  return settings;
}
