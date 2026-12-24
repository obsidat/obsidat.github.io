import { scryptAsync } from '@noble/hashes/scrypt';
import { concat, fromUtf8, toBase32Lower, utf8 } from './bytes';

export interface FileMeta { path: string; size: number; hash: string; mtime: number }
export interface FileRecordFields { path?: string; size?: number; hash?: string; mtime?: number; enc?: Uint8Array }
export interface VaultCodec {
  readonly encrypted: boolean;
  rkeyFor(path: string): Promise<string>;
  encodeBlob(plain: Uint8Array, rkey: string): Promise<Uint8Array>;
  decodeBlob(stored: Uint8Array, rkey: string): Promise<Uint8Array>;
  encodeMeta(meta: FileMeta, rkey: string): Promise<FileRecordFields>;
  decodeMeta(fields: FileRecordFields, rkey: string): Promise<FileMeta>;
}
export interface WrappedKey { kdf: 'scrypt'; logN: number; r: number; p: number; salt: Uint8Array; wrapped: Uint8Array }
export class WrongPassphraseError extends Error {
  constructor() { super('Wrong passphrase'); this.name = 'WrongPassphraseError'; }
}

async function encrypt(key: CryptoKey, data: Uint8Array, aad: Uint8Array): Promise<Uint8Array> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: Uint8Array.from(aad) }, key, Uint8Array.from(data));
  return concat(new Uint8Array([1]), iv, new Uint8Array(ciphertext));
}

async function decrypt(key: CryptoKey, data: Uint8Array, aad: Uint8Array): Promise<Uint8Array> {
  try {
    if (data[0] !== 1 || data.length < 29) throw new Error('Invalid ciphertext');
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: Uint8Array.from(data.subarray(1, 13)), additionalData: Uint8Array.from(aad) }, key, Uint8Array.from(data.subarray(13)));
    return new Uint8Array(plain);
  } catch {
    throw new Error('Decryption failed');
  }
}

async function aesKey(raw: Uint8Array): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', Uint8Array.from(raw), 'AES-GCM', false, ['encrypt', 'decrypt']);
}

export function createCodec(vaultKey: Uint8Array | null): VaultCodec {
  if (vaultKey === null) return {
    encrypted: false,
    async rkeyFor(path) { return toBase32Lower(new Uint8Array(await crypto.subtle.digest('SHA-256', utf8(path)))).slice(0, 32); },
    async encodeBlob(plain) { return plain; },
    async decodeBlob(stored) { return stored; },
    async encodeMeta(meta) { return { ...meta }; },
    async decodeMeta(fields) {
      const { path, size, hash, mtime } = fields;
      if (path === undefined || size === undefined || hash === undefined || mtime === undefined) throw new Error('Invalid file metadata');
      return { path, size, hash, mtime };
    },
  };
  const keys = (async () => {
    const ikm = await crypto.subtle.importKey('raw', Uint8Array.from(vaultKey), 'HKDF', false, ['deriveKey']);
    const derive = (info: string, algorithm: AesKeyGenParams | HmacKeyGenParams, usages: KeyUsage[]) => crypto.subtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(), info: utf8(info) }, ikm, algorithm, false, usages,
    );
    return {
      enc: await derive('obsidat/enc/v1', { name: 'AES-GCM', length: 256 }, ['encrypt', 'decrypt']),
      rkey: await derive('obsidat/rkey/v1', { name: 'HMAC', hash: 'SHA-256', length: 256 }, ['sign']),
    };
  })();
  return {
    encrypted: true,
    async rkeyFor(path) { return toBase32Lower(new Uint8Array(await crypto.subtle.sign('HMAC', (await keys).rkey, utf8(path)))).slice(0, 32); },
    async encodeBlob(plain, rkey) { return encrypt((await keys).enc, plain, utf8(rkey)); },
    async decodeBlob(stored, rkey) { return decrypt((await keys).enc, stored, utf8(rkey)); },
    async encodeMeta(meta, rkey) { return { enc: await encrypt((await keys).enc, utf8(JSON.stringify(meta)), utf8(`meta:${rkey}`)) }; },
    async decodeMeta(fields, rkey) {
      if (!fields.enc) throw new Error('Decryption failed');
      return JSON.parse(fromUtf8(await decrypt((await keys).enc, fields.enc, utf8(`meta:${rkey}`)))) as FileMeta;
    },
  };
}

export function generateVaultKey(): Uint8Array { return crypto.getRandomValues(new Uint8Array(32)); }

async function passphraseKey(passphrase: string, w: Pick<WrappedKey, 'salt' | 'logN' | 'r' | 'p'>): Promise<CryptoKey> {
  const raw = await scryptAsync(utf8(passphrase.normalize('NFKC')), w.salt, { N: 2 ** w.logN, r: w.r, p: w.p, dkLen: 32 });
  return aesKey(raw);
}

export async function wrapVaultKey(key: Uint8Array, passphrase: string): Promise<WrappedKey> {
  const params = { kdf: 'scrypt' as const, logN: 15, r: 8, p: 3, salt: crypto.getRandomValues(new Uint8Array(16)) };
  const wrapped = await encrypt(await passphraseKey(passphrase, params), key, utf8('obsidat/wrap/v1'));
  return { ...params, wrapped };
}

export async function unwrapVaultKey(w: WrappedKey, passphrase: string): Promise<Uint8Array> {
  const key = await passphraseKey(passphrase, w);
  try { return await decrypt(key, w.wrapped, utf8('obsidat/wrap/v1')); }
  catch { throw new WrongPassphraseError(); }
}
