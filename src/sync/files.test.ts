import { describe, expect, it, vi } from 'vitest';
import type { App } from 'obsidian';
import { fromUtf8, utf8 } from './bytes';

vi.mock('obsidian', () => ({ TFile: class {} }));
import { ConfigFiles } from './files';

const PLUGIN = '.obsidian/plugins/sync';
const BACKUPS = `${PLUGIN}/config-backup`;

function setup(initial: Record<string, string>) {
  const files = new Map(Object.entries({ [`${PLUGIN}/main.js`]: '', ...initial }));
  const folders = new Set<string>();
  const addFolders = (path: string) => { for (let i = path.indexOf('/'); i > 0; i = path.indexOf('/', i + 1)) folders.add(path.slice(0, i)); };
  for (const path of files.keys()) addFolders(path);
  const childOf = (dir: string) => (path: string) => path.startsWith(`${dir}/`) && !path.slice(dir.length + 1).includes('/');
  const adapter = {
    list: vi.fn(async (dir: string) => {
      if (!folders.has(dir)) throw new Error(`ENOENT ${dir}`);
      return { files: [...files.keys()].filter(childOf(dir)), folders: [...folders].filter(childOf(dir)) };
    }),
    stat: async (path: string) => files.has(path) ? { type: 'file', ctime: 1, mtime: 1.5, size: files.get(path)!.length } : null,
    exists: async (path: string) => files.has(path) || folders.has(path),
    readBinary: async (path: string) => utf8(files.get(path)!).buffer,
    writeBinary: vi.fn(async (path: string, data: ArrayBuffer) => {
      if (!folders.has(path.slice(0, path.lastIndexOf('/')))) throw new Error(`ENOENT ${path}`);
      files.set(path, fromUtf8(new Uint8Array(data)));
    }),
    copy: async (from: string, to: string) => {
      if (!folders.has(to.slice(0, to.lastIndexOf('/')))) throw new Error(`ENOENT ${to}`);
      files.set(to, files.get(from)!);
    },
    mkdir: async (path: string) => { folders.add(path); },
    remove: async (path: string) => { files.delete(path); },
    rmdir: async (path: string) => {
      folders.delete(path);
      for (const set of [files, folders]) for (const key of [...set.keys()]) if (key.startsWith(`${path}/`)) set.delete(key);
    },
  };
  const config = new ConfigFiles({ vault: { adapter, configDir: '.obsidian' } } as unknown as App, PLUGIN);
  const all = () => true;
  const backups = () => [...files].filter(([path]) => path.startsWith(BACKUPS)).map(([path, text]) => [path.split('/').slice(5).join('/'), text]);
  return { config, files, folders, adapter, backups, all };
}

describe('ConfigFiles', () => {
  it('lists the wanted files, with integer times and without entering other folders', async () => {
    const { config, adapter } = setup({
      '.obsidian/app.json': '{}', '.obsidian/workspace.json': '{}', '.obsidian/snippets/a.css': 'a',
      '.obsidian/themes/Nord/theme.css': 'b', '.obsidian/themes/Nord/README.md': 'c',
      '.obsidian/plugins/x/main.js': 'd', '.obsidian/plugins/x/data.json': 'e', '.obsidian/plugins/x/node_modules/y/main.js': 'f',
    });
    const found = await config.scan(path => path !== '.obsidian/workspace.json' && !path.startsWith(PLUGIN));
    expect(found.map(file => file.path).sort()).toEqual([
      '.obsidian/app.json', '.obsidian/plugins/x/data.json', '.obsidian/plugins/x/main.js', '.obsidian/snippets/a.css', '.obsidian/themes/Nord/theme.css',
    ]);
    expect(found.every(file => Number.isInteger(file.mtime))).toBe(true);
    expect(adapter.list.mock.calls.flat()).not.toContain('.obsidian/plugins/x');
  });

  it('fails instead of returning a partial list', async () => {
    const { config, adapter, all } = setup({ '.obsidian/app.json': '{}', '.obsidian/snippets/a.css': 'a' });
    const list = adapter.list.getMockImplementation()!;
    adapter.list.mockImplementation(async dir => { if (dir.endsWith('/snippets')) throw new Error('EACCES'); return list(dir); });
    await expect(config.scan(all)).rejects.toThrow('EACCES');
    adapter.list.mockResolvedValue({ files: [], folders: [] });
    await expect(config.scan(all)).rejects.toThrow('Could not list .obsidian');
  });

  it('backs up a file before replacing it', async () => {
    const { config, files, adapter, backups, all } = setup({ '.obsidian/app.json': 'mine' });
    await config.scan(all);
    adapter.writeBinary.mockRejectedValueOnce(new Error('disk full'));
    await expect(config.write('.obsidian/app.json', utf8('theirs'), 1)).rejects.toThrow('disk full');
    expect(backups()).toEqual([['app.json', 'mine']]);
    await config.write('.obsidian/app.json', utf8('theirs'), 1);
    expect(files.get('.obsidian/app.json')).toBe('theirs');
  });

  it('creates missing folders and makes no backup for a new file', async () => {
    const { config, files, backups, all } = setup({});
    await config.scan(all);
    await config.write('.obsidian/themes/Nord/theme.css', utf8('css'), 1);
    expect(files.get('.obsidian/themes/Nord/theme.css')).toBe('css');
    expect(backups()).toEqual([]);
  });

  it('removes a theme folder only once it is empty', async () => {
    const { config, folders, backups, all } = setup({ '.obsidian/themes/Nord/theme.css': 'css', '.obsidian/themes/Nord/manifest.json': '{}' });
    await config.scan(all);
    await config.remove('.obsidian/themes/Nord/theme.css');
    expect(folders.has('.obsidian/themes/Nord')).toBe(true);
    await config.remove('.obsidian/themes/Nord/manifest.json');
    expect(folders.has('.obsidian/themes/Nord')).toBe(false);
    expect(folders.has('.obsidian/themes')).toBe(true);
    expect(backups()).toEqual([['themes/Nord/theme.css', 'css'], ['themes/Nord/manifest.json', '{}']]);
  });

  it('keeps a plugin folder that still holds its settings', async () => {
    const { config, files, folders, all } = setup({ '.obsidian/plugins/x/main.js': 'js', '.obsidian/plugins/x/data.json': '{}' });
    await config.scan(all);
    await config.remove('.obsidian/plugins/x/main.js');
    expect(folders.has('.obsidian/plugins/x')).toBe(true);
    expect(files.has('.obsidian/plugins/x/data.json')).toBe(true);
  });

  it('keeps the 10 newest backups', async () => {
    const old = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`${BACKUPS}/2020-01-${String(i + 1).padStart(2, '0')}/app.json`, 'x']));
    const { config, folders, all } = setup({ '.obsidian/app.json': 'mine', ...old });
    await config.scan(all);
    await config.write('.obsidian/app.json', utf8('theirs'), 1);
    const kept = [...folders].filter(path => path.startsWith(`${BACKUPS}/`)).sort();
    expect(kept).toHaveLength(10);
    expect(kept[0]).toBe(`${BACKUPS}/2020-01-04`);
  });
});
