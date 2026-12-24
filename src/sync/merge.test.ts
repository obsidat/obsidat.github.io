import { describe, expect, it } from 'vitest';
import { conflictCopyPath, isMergeable, mergeText } from './merge';
import { isSyncable } from './rules';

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
