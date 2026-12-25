import type { ConfigCategory } from '../sync/config-rules';

export interface ConfigToggle { id: ConfigCategory; name: string; desc: string; warning?: string }
export const CONFIG_TOGGLES: ConfigToggle[] = [
  { id: 'core', name: 'App settings', desc: 'Editor and file settings, hotkeys, and core plugins with their settings.' },
  { id: 'appearance', name: 'Appearance', desc: 'Appearance settings, themes and CSS snippets.' },
  { id: 'plugins', name: 'Community plugins', desc: 'Installed plugins and which of them are enabled.',
    warning: 'Plugins installed on your other devices will also run on this one after a reload.' },
  { id: 'pluginData', name: 'Community plugin settings', desc: 'Can include API keys, which every device joined to this vault receives.',
    warning: 'Plugin settings can include API keys, which every device joined to this vault receives.' },
];
