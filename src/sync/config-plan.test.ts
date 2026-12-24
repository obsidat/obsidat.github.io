import { describe, expect, it } from 'vitest';
import { fromUtf8, utf8 } from './bytes';
import { keepPluginEnabled, planConfig, SETTLE_MS } from './config-plan';
import { planSync, type BaseEntry, type LocalFile, type RemoteFile } from './planner';

const scope = { configDir: '.obsidian', pluginId: 'sync', pluginFolder: 'sync' };
const NOW = 1_000_000_000;
const OLD = NOW - 10 * SETTLE_MS;
type Side = Record<string, string | [hash: string, mtime: number]>;

/** Files are named relative to plugin `x`; each value is a hash, optionally with a modification time. */
function plan(l: Side, r: Side, b: Record<string, string>, folder = '.obsidian/plugins/x') {
  const entries = (side: Side) => Object.entries(side).map(([name, value]) => {
    const [hash, mtime] = typeof value === 'string' ? [value, OLD] : value;
    return { path: `${folder}/${name}`, hash, mtime, size: 1 };
  });
  const sides = {
    local: new Map<string, LocalFile>(entries(l).map(file => [file.path, file])),
    remote: new Map<string, RemoteFile>(entries(r).map(file => [file.path, { ...file, rkey: 'k', cid: 'c', blobCid: 'b' }])),
    base: new Map<string, BaseEntry>(Object.entries(b).map(([name, hash]) => [`${folder}/${name}`, { hash, rkey: 'k' }])),
  };
  return Object.fromEntries(planConfig(planSync(sides), sides, scope, NOW).map(({ kind, path }) => [path.slice(folder.length + 1), kind]));
}
const v = (version: string, mtime = OLD): Side => ({ 'manifest.json': [`m${version}`, mtime], 'main.js': [`j${version}`, mtime] });
const base = (version: string) => ({ 'manifest.json': `m${version}`, 'main.js': `j${version}` });

describe('planConfig', () => {
  it('leaves ordinary installs, updates and removals alone', () => {
    expect(plan(v('1'), {}, {})).toEqual({ 'manifest.json': 'upload', 'main.js': 'upload' });
    expect(plan(v('2'), v('1'), base('1'))).toEqual({ 'manifest.json': 'upload', 'main.js': 'upload' });
    expect(plan(v('1'), v('2'), base('1'))).toEqual({ 'manifest.json': 'download', 'main.js': 'download' });
    expect(plan({}, v('1'), base('1'))).toEqual({ 'manifest.json': 'deleteRemote', 'main.js': 'deleteRemote' });
    expect(plan(v('1'), {}, base('1'))).toEqual({ 'manifest.json': 'deleteLocal', 'main.js': 'deleteLocal' });
    expect(plan(v('1'), v('1'), base('1'))).toEqual({});
  });

  it('picks one side for the whole plugin when both changed', () => {
    // Per file, manifest.json is newer remotely and main.js locally.
    const l: Side = { 'manifest.json': ['m2', OLD], 'main.js': ['j2', OLD + 5] };
    const r: Side = { 'manifest.json': ['m3', OLD + 9], 'main.js': ['j3', OLD + 1] };
    expect(plan(l, r, base('1'))).toEqual({ 'manifest.json': 'download', 'main.js': 'download' });
    expect(plan(r, l, base('1'))).toEqual({ 'manifest.json': 'upload', 'main.js': 'upload' });
  });

  it('applies the winner to files only one side changed', () => {
    const l = { ...v('2', OLD + 9), 'styles.css': 's1' }, r = { ...v('3'), 'styles.css': 's3' };
    expect(plan(l, r, { ...base('1'), 'styles.css': 's1' })).toEqual({ 'manifest.json': 'upload', 'main.js': 'upload', 'styles.css': 'upload' });
    expect(plan({ ...v('2'), 'styles.css': 's2' }, v('3', OLD + 9), base('1'))).toEqual({ 'manifest.json': 'download', 'main.js': 'download', 'styles.css': 'deleteLocal' });
  });

  it('lets an update beat a removal', () => {
    const files = (side: Side) => ({ ...side, 'styles.css': 's1' }), old = { ...base('1'), 'styles.css': 's1' };
    expect(plan(files(v('2')), {}, old)).toEqual({ 'manifest.json': 'upload', 'main.js': 'upload', 'styles.css': 'upload' });
    expect(plan({}, files(v('2')), old)).toEqual({ 'manifest.json': 'download', 'main.js': 'download', 'styles.css': 'download' });
  });

  it('takes the remote version on first sync, even if older', () => {
    expect(plan(v('9', OLD + 9), v('1'), {})).toEqual({ 'manifest.json': 'download', 'main.js': 'download' });
    // Still true if the first attempt stopped after main.js.
    expect(plan({ 'manifest.json': ['m9', OLD + 9], 'main.js': 'j1' }, v('1'), { 'main.js': 'j1' })).toEqual({ 'manifest.json': 'download' });
  });

  it('sends nothing while a plugin is being written', () => {
    expect(plan(v('1', NOW - 1), {}, {})).toEqual({});
    expect(plan({ 'manifest.json': ['m2', NOW - 1], 'main.js': 'j1' }, v('1'), base('1'))).toEqual({});
    expect(plan(v('2', NOW - 1), v('3'), base('1'))).toEqual({});
  });

  it('sends nothing from a partial plugin', () => {
    expect(plan({ 'manifest.json': 'm1' }, {}, {})).toEqual({});
    expect(plan({ 'main.js': 'j1' }, v('1'), base('1'))).toEqual({});
  });

  it('finishes a partial download or removal', () => {
    expect(plan({ 'manifest.json': 'm1' }, v('1'), { 'manifest.json': 'm1' })).toEqual({ 'main.js': 'download' });
    expect(plan({ 'manifest.json': ['m1', NOW - 1] }, v('1', NOW - 1), { 'manifest.json': 'm1' })).toEqual({ 'main.js': 'download' });
    expect(plan({ 'manifest.json': 'leftover' }, v('1'), {})).toEqual({ 'manifest.json': 'download', 'main.js': 'download' });
    expect(plan({ 'manifest.json': 'm1' }, {}, { 'manifest.json': 'm1' })).toEqual({ 'manifest.json': 'deleteLocal' });
  });

  it('syncs plugin settings on their own, without waiting', () => {
    expect(plan({ 'data.json': ['d2', NOW] }, { 'data.json': 'd1' }, { 'data.json': 'd1' })).toEqual({ 'data.json': 'upload' });
    expect(plan({ 'data.json': ['d2', NOW] }, { 'data.json': 'd3' }, { 'data.json': 'd1' })).toEqual({ 'data.json': 'upload' });
    expect(plan({ 'data.json': ['d2', NOW] }, { 'data.json': 'd3' }, {})).toEqual({ 'data.json': 'download' });
  });

  it('does not touch note conflicts', () => {
    expect(plan({ 'a.md': 'l' }, { 'a.md': 'r' }, {}, 'notes')).toEqual({ 'a.md': 'conflict' });
  });
});

describe('keepPluginEnabled', () => {
  it('adds a missing id and otherwise returns the same bytes', () => {
    expect(JSON.parse(fromUtf8(keepPluginEnabled(utf8('["a"]'), 'sync')))).toEqual(['a', 'sync']);
    const list = utf8('["sync","a"]');
    expect(keepPluginEnabled(list, 'sync')).toBe(list);
  });
  it('rejects anything but a list', () => expect(() => keepPluginEnabled(utf8('{}'), 'sync')).toThrow('Invalid community plugin list'));
});
