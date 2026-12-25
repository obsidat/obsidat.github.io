import { type BlobRef, type Client, type DidString, type LexMap, asDatetimeString, currentDatetimeString, getBlobCid, parseCid, XrpcAuthenticationError, XrpcFetchError, XrpcResponseError } from '@atproto/lex';
import { lexicons, personalspace, SpaceClient, SpaceManager, type SpaceReader } from '@atproto/lex-space';
import { io } from './lexicons/index.js';
import { toBase32Lower } from './sync/bytes';
import type { FileMeta, FileRecordFields, VaultCodec, WrappedKey } from './sync/codec';
import type { RemoteFile } from './sync/planner';

export { parseCid };
export type RepoHead = SpaceReader.RepoHead;
export type CidLookup = SpaceReader.CidLookup;

export interface RemoteVaultInfo {
  skey: string;
  name: string;
  createdAt: string;
  encryption?: WrappedKey;
}

export function newVaultId(): string {
  return toBase32Lower(crypto.getRandomValues(new Uint8Array(10)));
}

function isRecordNotFound(error: unknown): boolean {
  return error instanceof XrpcResponseError && error.error === 'RecordNotFound';
}

function vaultInfo(skey: string, manifest: io.github.obsidat.sync.manifest.Main): RemoteVaultInfo {
  const { name, createdAt, encryption } = manifest;
  if (encryption && encryption.kdf !== 'scrypt') throw new Error(`Unsupported vault encryption: ${encryption.kdf}`);
  return { skey, name, createdAt, ...(encryption ? { encryption: { ...encryption, kdf: 'scrypt' as const } } : {}) };
}

export async function listVaults(client: Client): Promise<RemoteVaultInfo[]> {
  const result: RemoteVaultInfo[] = [];
  let cursor: string | undefined;
  do {
    const response = await client.call(lexicons.com.atproto.space.listSpaces, {
      spaceType: io.github.obsidat.sync.vault.$spaceType, spaceDid: client.assertDid, cursor,
    });
    for (const { space } of response.spaces) {
      const skey = space.slice(space.lastIndexOf('/') + 1);
      const vault = new RemoteVault(client, client.assertDid, skey);
      try { result.push(vaultInfo(skey, (await vault.getManifest()).value)); }
      catch (error) { if (!isRecordNotFound(error)) throw error; }
    }
    cursor = response.cursor;
  } while (cursor);
  return result;
}

export async function createVault(client: Client, name: string, wrapped?: WrappedKey): Promise<RemoteVaultInfo> {
  const skey = newVaultId();
  const space = await SpaceClient.createSpace(client.agent, io.github.obsidat.sync.vault, {
    skey, policy: personalspace.policy.$build({}),
  });
  const createdAt = currentDatetimeString();
  const manifest = io.github.obsidat.sync.manifest.$build({ name, createdAt, formatVersion: 1, ...(wrapped ? { encryption: wrapped } : {}) });
  await space.put(manifest, { rkey: 'self' });
  return vaultInfo(skey, manifest);
}

export async function deleteVault(client: Client, skey: string): Promise<void> {
  const space = SpaceClient.openSpace(io.github.obsidat.sync.vault, { authority: client.assertDid, skey }, { agent: client.agent });
  await new SpaceManager(space.agent, space.uri).deleteSpace();
}

/** A malformed remote record must abort a pull, never masquerade as a deletion. */
export class InvalidRemoteFileError extends Error {
  constructor(rkey: string, cause?: unknown) {
    super(`Invalid remote file record: ${rkey}`, { cause });
    this.name = 'InvalidRemoteFileError';
  }
}

/**
 * Checked before uploading as well as after downloading, because one invalid record stops every device from syncing.
 * Names that only some platforms allow are valid here; the sync engine skips those files.
 */
export function isValidMeta(meta: FileMeta): boolean {
  return typeof meta.path === 'string' && meta.path.length <= 4096 &&
    meta.path.split('/').every(part => part !== '' && part !== '.' && part !== '..') &&
    Number.isSafeInteger(meta.size) && meta.size >= 0 &&
    Number.isSafeInteger(meta.mtime) && meta.mtime >= 0 &&
    typeof meta.hash === 'string' && /^[0-9a-f]{64}$/.test(meta.hash);
}

export class RemoteVault {
  private readonly space;
  private readonly did: DidString;
  constructor(private readonly client: Client, did: string, skey: string) {
    if (did !== client.assertDid) throw new Error('Vault DID does not match the authenticated account');
    this.did = client.assertDid;
    this.space = SpaceClient.openSpace(io.github.obsidat.sync.vault, { authority: this.did, skey }, { agent: client.agent });
  }

  pull(head: RepoHead | undefined, lookup: CidLookup): Promise<SpaceReader.RepoPull> {
    return this.space.pullRepo({ repo: this.did, head, lookup });
  }
  async getFileCid(rkey: string): Promise<string | null> {
    try { return (await this.space.get(io.github.obsidat.sync.file.$type, { rkey })).cid; }
    catch (error) { if (isRecordNotFound(error)) return null; throw error; }
  }

  async uploadBlob(bytes: Uint8Array): Promise<BlobRef> {
    return (await this.client.uploadBlob(bytes, { encoding: 'application/octet-stream' })).body.blob;
  }

  async putFile(rkey: string, fields: FileRecordFields & { blob: BlobRef; updatedAt: string; deviceId: string }): Promise<void> {
    await this.space.put(io.github.obsidat.sync.file.$build({ ...fields, updatedAt: asDatetimeString(fields.updatedAt) }), { rkey });
  }

  async deleteFile(rkey: string): Promise<void> {
    await this.space.delete(io.github.obsidat.sync.file.$type, { rkey });
  }

  async downloadBlob(blobCid: string): Promise<Uint8Array> {
    return (await this.space.getBlob({ repo: this.did, cid: blobCid })).body;
  }

  getManifest() {
    return this.space.get(io.github.obsidat.sync.manifest.$type, { rkey: 'self', repo: this.did });
  }

  /** Whether a codec has this vault's key. Also false if the vault has no file to check it against. */
  async canDecrypt(codec: VaultCodec): Promise<boolean> {
    const { records: [record] } = await this.space.list(io.github.obsidat.sync.file.$type, { repo: this.did, limit: 1 });
    if (!record?.valid) return false;
    try { await codec.decodeMeta(record.value, record.rkey); return true; }
    catch { return false; }
  }

  async toRemoteFile(rkey: string, cid: string, record: LexMap, codec: VaultCodec): Promise<RemoteFile> {
    try {
      const parsed = io.github.obsidat.sync.file.$parse(record);
      const meta = await codec.decodeMeta(parsed, rkey);
      if (!meta || !isValidMeta(meta) || await codec.rkeyFor(meta.path) !== rkey) throw new Error('Invalid file metadata');
      return { rkey, cid, blobCid: getBlobCid(parsed.blob).toString(), path: meta.path, size: meta.size, hash: meta.hash, mtime: meta.mtime };
    } catch (cause) {
      throw new InvalidRemoteFileError(rkey, cause);
    }
  }
}

export function classifyError(error: unknown): 'auth' | 'offline' | 'space-gone' | 'other' {
  if (error instanceof XrpcResponseError && (error.error === 'SpaceNotFound' || error.error === 'SpaceDeleted')) return 'space-gone';
  if (error instanceof XrpcAuthenticationError || (error instanceof Error && /^(OAuth|Token)/.test(error.name))) return 'auth';
  if (error instanceof XrpcFetchError || error instanceof TypeError ||
      (error instanceof XrpcResponseError && error.status >= 500) ||
      (typeof navigator !== 'undefined' && navigator.onLine === false)) return 'offline';
  return 'other';
}
