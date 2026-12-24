import { describe, expect, it, vi } from 'vitest';
import type { App, TFile } from 'obsidian';
import type AtprotoSyncPlugin from '../main';
import { shareClosure } from './closure';
import { shareFiles } from './share';
import { renderNote } from './render';

vi.mock('obsidian', () => ({ Notice: class {}, Platform: { isMobile: false } }));
vi.mock('./render', () => ({ renderNote: vi.fn() }));

function file(path: string): TFile {
  const name = path.split('/').pop()!;
  return { path, name, basename: name.slice(0, name.lastIndexOf('.')), extension: name.split('.').pop()!, stat: { mtime: 1, size: 1 } } as TFile;
}

describe('public sharing', () => {
  it('walks linked notes breadth-first without following links from attachments', () => {
    const root = file('root.md'), note = file('note.md'), image = file('image.png'), hidden = file('hidden.md');
    const files = new Map([root, note, image, hidden].map(f => [f.path, f]));
    const app = { vault: { getFileByPath: (path: string) => files.get(path) }, metadataCache: { resolvedLinks: {
      'root.md': { 'note.md': 1, 'image.png': 1 }, 'note.md': { 'root.md': 1 }, 'image.png': { 'hidden.md': 1 },
    } } } as unknown as App;
    expect(shareClosure(app, root).map(f => f.path)).toEqual(['root.md', 'note.md', 'image.png']);
  });

  it('does not expose failed assets or write a root URL if publication fails', async () => {
    const root = file('root.md'), other = file('other.md'), image = file('image.png'), excluded = file('private.md');
    const frontmatter = vi.fn(), clipboard = vi.fn();
    vi.stubGlobal('navigator', { clipboard: { writeText: clipboard } });
    const uploadBlob = vi.fn().mockRejectedValueOnce(new Error('asset failed')).mockResolvedValue({ body: { blob: {} } });
    const put = vi.fn().mockRejectedValueOnce(new Error('root failed')).mockResolvedValue({});
    const plugin = {
      settings: { did: 'did:plc:test', shares: {} },
      auth: { getClient: async () => ({ uploadBlob, put }), getSession: async () => ({ getTokenInfo: async () => ({ aud: 'https://pds.example' }) }) },
      app: { vault: { getName: () => 'vault', readBinary: async () => new ArrayBuffer(1) }, fileManager: { processFrontMatter: frontmatter } },
      saveSettings: vi.fn(),
    } as unknown as AtprotoSyncPlugin;
    vi.mocked(renderNote).mockImplementation(async (_app, _file, links) => {
      expect(links.asset(image)).toBeNull();
      expect(links.note(excluded, '')).toBeNull();
      expect(links.note(other, '#heading')).toContain('/f/did%3Aplc%3Atest/');
      return '<p>test</p>';
    });
    await shareFiles(plugin, root, [root, other, image]);
    expect(frontmatter).not.toHaveBeenCalled();
    expect(clipboard).not.toHaveBeenCalled();
    expect(plugin.settings.shares['root.md']).toBeUndefined();
    expect(plugin.settings.shares['other.md']).toBeDefined();
  });
});
