import { Platform, type Plugin } from 'obsidian';
import { toBase32Lower } from './sync/bytes';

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
}

export const DEFAULT_SETTINGS: Settings = {
  autoSync: true, pollIntervalSec: 30, excludedFolders: [], maxFileSizeMB: 50,
  deviceId: '', deviceName: Platform.isMobile ? 'mobile' : 'desktop', shares: {},
};

export async function loadSettings(plugin: Plugin): Promise<Settings> {
  const saved = await plugin.loadData() as Partial<Settings> | null;
  const settings = { ...DEFAULT_SETTINGS, ...saved };
  if (!settings.deviceId) settings.deviceId = toBase32Lower(crypto.getRandomValues(new Uint8Array(5)));
  settings.pollIntervalSec = Math.max(10, Math.min(300, settings.pollIntervalSec || 30));
  settings.excludedFolders = Array.isArray(settings.excludedFolders) ? settings.excludedFolders : [];
  settings.shares = settings.shares || {};
  return settings;
}
