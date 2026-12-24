import { describe, expect, it } from 'vitest';
import { conflictCopyPath, isMergeable, mergeText } from './merge';
import { isPortable, isSyncable } from './rules';

describe('mergeText', () => {
  it('merges disjoint edits', () => expect(mergeText('one\ntwo\nthree\n', 'ONE\ntwo\nthree\n', 'one\ntwo\nTHREE\n')).toBe('ONE\ntwo\nTHREE\n'));
  it('rejects conflicting edits', () => expect(mergeText('one\n', 'local\n', 'remote\n')).toBeNull());
  it('accepts identical edits', () => expect(mergeText('one\n', 'same\n', 'same\n')).toBe('same\n'));
  it('recognizes text extensions', () => { expect(isMergeable('note.MD')).toBe(true); expect(isMergeable('a.txt')).toBe(true); expect(isMergeable('a.png')).toBe(false); });
});
describe('conflictCopyPath', () => {
  const now = new Date(2026, 0, 2, 3, 4);
  it('preserves directory and extension', () => expect(conflictCopyPath('dir/note.md', 'desktop', now)).toBe('dir/note (conflict desktop 2026-01-02 0304).md'));
  it('handles names without directory or extension', () => expect(conflictCopyPath('note', 'mobile', now)).toBe('note (conflict mobile 2026-01-02 0304)'));
});
describe('isPortable', () => {
  it.each(['What?.md', 'a: b.md', 'a\\b.md', 'x "y".md', 'Etc./b.md', 'dir /b.md', 'note.', 'a//b', 'a\u0000.md'])('refuses %j', path => expect(isPortable(path)).toBe(false));
  it.each(['Notes/a.md', "it's (1) & [x] #tag.md", '日記/é.md', 'v1.2.md', '.hidden'])('allows %j', path => expect(isPortable(path)).toBe(true));
});
describe('isSyncable', () => {
  const settings = { excludedFolders: ['Notes'], maxFileBytes: 10 };
  it('excludes hidden segments and folder descendants', () => {
    expect(isSyncable('.obsidian/a', settings, 1)).toBe(false);
    expect(isSyncable('dir/.hidden/a', settings, 1)).toBe(false);
    expect(isSyncable('Notes/a', settings, 1)).toBe(false);
    expect(isSyncable('Notes2/a', settings, 1)).toBe(true);
  });
  it('excludes oversized files', () => { expect(isSyncable('a', settings, 11)).toBe(false); expect(isSyncable('a', settings, 10)).toBe(true); });
});
