import { describe, expect, it } from 'vitest';
import { concat, fromBase64, fromUtf8, sha256Hex, toBase32Lower, toBase64, utf8 } from './bytes';
import { createCodec, generateVaultKey, unwrapVaultKey, wrapVaultKey, WrongPassphraseError } from './codec';

const meta = { path: 'Notes/example.md', size: 5, hash: 'abc', mtime: 123 };
describe('byte utilities', () => {
  it('encodes bytes and hashes', async () => {
    expect(toBase32Lower(utf8('foobar'))).toBe('mzxw6ytboi');
    expect(fromUtf8(fromBase64(toBase64(utf8('hello'))))).toBe('hello');
    expect(fromUtf8(concat(utf8('hel'), utf8('lo')))).toBe('hello');
    expect(await sha256Hex(utf8('abc'))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});
describe('vault codec', () => {
  it.each([false, true])('roundtrips blobs and metadata (encrypted=%s)', async encrypted => {
    const codec = createCodec(encrypted ? generateVaultKey() : null);
    const rkey = await codec.rkeyFor(meta.path);
    const blob = await codec.encodeBlob(utf8('hello'), rkey);
    const fields = await codec.encodeMeta(meta, rkey);
    expect(codec.encrypted).toBe(encrypted);
    expect(fromUtf8(await codec.decodeBlob(blob, rkey))).toBe('hello');
    expect(await codec.decodeMeta(fields, rkey)).toEqual(meta);
    if (encrypted) expect(Object.keys(fields)).toEqual(['enc']);
    else expect(fields).toEqual(meta);
  });
  it('derives stable distinct opaque keys and authenticates data and context', async () => {
    const codec = createCodec(generateVaultKey());
    const a = await codec.rkeyFor(meta.path), b = await codec.rkeyFor('other');
    expect(await codec.rkeyFor(meta.path)).toBe(a);
    expect(a).not.toBe(b);
    expect(a).not.toBe(await createCodec(null).rkeyFor(meta.path));
    const blob = await codec.encodeBlob(utf8('hello'), a);
    await expect(codec.decodeBlob(blob, b)).rejects.toThrow('Decryption failed');
    const damaged = blob.slice(); damaged[damaged.length - 1] ^= 1;
    await expect(codec.decodeBlob(damaged, a)).rejects.toThrow('Decryption failed');
    damaged[0] = 2;
    await expect(codec.decodeBlob(damaged, a)).rejects.toThrow('Decryption failed');
    const fields = await codec.encodeMeta(meta, a);
    await expect(codec.decodeMeta(fields, b)).rejects.toThrow('Decryption failed');
  });
  it('wraps and unwraps keys and rejects incorrect passphrases', async () => {
    const key = generateVaultKey();
    const wrapped = await wrapVaultKey(key, 'password');
    expect(await unwrapVaultKey(wrapped, 'password')).toEqual(key);
    await expect(unwrapVaultKey(wrapped, 'wrong')).rejects.toBeInstanceOf(WrongPassphraseError);
  }, 30000);
});
