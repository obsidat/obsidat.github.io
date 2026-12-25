import { describe, expect, it } from 'vitest';
import { parseCid, type LexMap } from '@atproto/lex';
import { InvalidRemoteFileError, RemoteVault, classifyError, newVaultId } from './remote';
import { createCodec, generateVaultKey, type FileMeta } from './sync/codec';

const blobCid = 'bafkreigh2akiscaildc4w4533q4v7qgg6w7i45a7s2axnjh2sn2lk7cx5i';
const blob = { $type: 'blob' as const, ref: parseCid(blobCid), mimeType: 'application/octet-stream', size: 5 };
const meta: FileMeta = { path: 'Notes/example.md', size: 5, hash: 'a'.repeat(64), mtime: 123 };
const vault = Object.create(RemoteVault.prototype) as RemoteVault;

describe('remote file validation', () => {
  it.each([false, true])('accepts valid metadata (encrypted=%s)', async encrypted => {
    const codec = createCodec(encrypted ? generateVaultKey() : null);
    const rkey = await codec.rkeyFor(meta.path);
    const record = { $type: 'io.github.obsidat.sync.file', blob, updatedAt: '2026-01-01T00:00:00.000Z', deviceId: 'device', ...await codec.encodeMeta(meta, rkey) };
    expect(await vault.toRemoteFile(rkey, 'record-cid', record, codec)).toEqual({ rkey, cid: 'record-cid', blobCid, ...meta });
  });
  it.each(['What?.md', 'a: b.md', 'Etc./note.md'])('accepts %s, which only some platforms allow', async path => {
    const codec = createCodec(null);
    const rkey = await codec.rkeyFor(path);
    const record = { $type: 'io.github.obsidat.sync.file', blob, updatedAt: '2026-01-01T00:00:00.000Z', deviceId: 'device', ...meta, path };
    expect((await vault.toRemoteFile(rkey, 'cid', record, codec)).path).toBe(path);
  });
  it.each(['../outside.md', '/absolute.md', 'a/../b', 'a//b', 'a/./b', ''])('rejects unsafe path %j', async path => {
    const codec = createCodec(null);
    const rkey = await codec.rkeyFor(path);
    const record = { $type: 'io.github.obsidat.sync.file', blob, updatedAt: '2026-01-01T00:00:00.000Z', deviceId: 'device', ...meta, path };
    await expect(vault.toRemoteFile(rkey, 'cid', record, codec)).rejects.toBeInstanceOf(InvalidRemoteFileError);
  });
  it('rejects wrong keys, malformed metadata, and malformed records', async () => {
    const codec = createCodec(null);
    const rkey = await codec.rkeyFor(meta.path);
    const record = { $type: 'io.github.obsidat.sync.file', blob, updatedAt: '2026-01-01T00:00:00.000Z', deviceId: 'device', ...meta };
    for (const [key, value] of [['wrong', record], [rkey, { ...record, size: -1 }], [rkey, { ...record, hash: 'invalid' }], [rkey, { ...record, blob: 'bad' }]] as [string, LexMap][]) {
      await expect(vault.toRemoteFile(key, 'cid', value, codec)).rejects.toBeInstanceOf(InvalidRemoteFileError);
    }
  });
  it('does not let decoded extra fields override identity', async () => {
    const codec = createCodec(generateVaultKey());
    const rkey = await codec.rkeyFor(meta.path);
    const record = { $type: 'io.github.obsidat.sync.file', blob, updatedAt: '2026-01-01T00:00:00.000Z', deviceId: 'device', ...await codec.encodeMeta({ ...meta, rkey: 'evil', cid: 'evil', blobCid: 'evil' } as FileMeta, rkey) };
    expect(await vault.toRemoteFile(rkey, 'cid', record, codec)).toEqual({ rkey, cid: 'cid', blobCid, ...meta });
  });
});

describe('canDecrypt', () => {
  const check = async (key: Uint8Array | null, records: unknown[]) => {
    const remote = Object.assign(Object.create(RemoteVault.prototype), { space: { list: async () => ({ records }) } }) as RemoteVault;
    return remote.canDecrypt(createCodec(key));
  };
  it('accepts only the key the vault was written with', async () => {
    const key = generateVaultKey(), codec = createCodec(key);
    const rkey = await codec.rkeyFor(meta.path);
    const records = [{ rkey, valid: true, value: await codec.encodeMeta(meta, rkey) }];
    expect(await check(key, records)).toBe(true);
    expect(await check(generateVaultKey(), records)).toBe(false);
  });
  it('does not vouch for a key when there is nothing to check', async () => {
    expect(await check(generateVaultKey(), [])).toBe(false);
    expect(await check(generateVaultKey(), [{ rkey: 'x', valid: false }])).toBe(false);
  });
});

describe('remote utilities', () => {
  it('generates lowercase 16-character vault keys', () => expect(newVaultId()).toMatch(/^[a-z2-7]{16}$/));
  it('classifies errors without requiring navigator', () => {
    expect(classifyError(new TypeError('fetch failed'))).toBe('offline');
    const auth = new Error('expired'); auth.name = 'OAuthError';
    expect(classifyError(auth)).toBe('auth');
    expect(classifyError(new Error('other'))).toBe('other');
  });
});
