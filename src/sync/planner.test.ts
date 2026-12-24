import { describe, expect, it } from 'vitest';
import { planSync } from './planner';
import type { BaseEntry, LocalFile, RemoteFile } from './planner';

describe('planSync', () => {
  it.each([
    [null, null, null, null], [null, null, 'a', 'forget'],
    ['a', null, null, 'upload'], ['a', null, 'a', 'deleteLocal'], ['b', null, 'a', 'upload'],
    [null, 'a', null, 'download'], [null, 'a', 'a', 'deleteRemote'], [null, 'b', 'a', 'download'],
    ['a', 'a', 'a', null], ['a', 'a', null, 'adopt'], ['a', 'a', 'b', 'adopt'], ['a', 'b', null, 'conflict'],
    ['a', 'b', 'a', 'download'], ['a', 'b', 'b', 'upload'], ['a', 'b', 'c', 'conflict'],
  ])('plans local %s remote %s base %s as %s', (l, r, b, expected) => {
    const path = 'file';
    const local = new Map<string, LocalFile>(l === null ? [] : [[path, { path, hash: l, size: 1, mtime: 1 }]]);
    const remote = new Map<string, RemoteFile>(r === null ? [] : [[path, { path, hash: r, size: 1, mtime: 1, rkey: 'k', cid: 'c', blobCid: 'b' }]]);
    const base = new Map<string, BaseEntry>(b === null ? [] : [[path, { hash: b, rkey: 'k' }]]);
    expect(planSync({ local, remote, base })).toEqual(expected ? [{ kind: expected, path }] : []);
  });
  it('sorts actions by path regardless of input order', () => {
    const local = new Map(['z', 'a', 'm'].map(path => [path, { path, hash: path, size: 0, mtime: 0 }]));
    expect(planSync({ local, remote: new Map(), base: new Map() }).map(a => a.path)).toEqual(['a', 'm', 'z']);
  });
});
