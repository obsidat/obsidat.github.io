import { asDatetimeString, getBlobCid } from '@atproto/lex';
import { Notice, Platform, type TFile } from 'obsidian';
import type AtprotoSyncPlugin from '../main';
import { blue } from '../lexicons/index.js';
import { VIEWER_URL } from '../constants';
import { sha256Hex, toBase32Lower, utf8 } from '../sync/bytes';
import { mimeFor } from './mime';
import { renderNote } from './render';

async function pdsOrigin(did: string, audience: string): Promise<string> {
  try { const url = new URL(audience); if (url.protocol === 'https:') return url.origin; } catch { /* resolve the DID document */ }
  let documentUrl: string;
  if (did.startsWith('did:plc:')) documentUrl = `https://plc.directory/${encodeURIComponent(did)}`;
  else if (did.startsWith('did:web:')) {
    const parts = did.slice(8).split(':').map(decodeURIComponent);
    documentUrl = `https://${parts[0]}${parts.length > 1 ? `/${parts.slice(1).map(encodeURIComponent).join('/')}/did.json` : '/.well-known/did.json'}`;
  } else throw new Error('Cannot resolve the account PDS');
  const response = await fetch(documentUrl);
  if (!response.ok) throw new Error('Could not resolve the account PDS');
  const doc = await response.json() as { service?: { id?: string; serviceEndpoint?: string }[] };
  const endpoint = doc.service?.find(service => service.id?.endsWith('#atproto_pds'))?.serviceEndpoint;
  if (!endpoint || new URL(endpoint).protocol !== 'https:') throw new Error('Account has no HTTPS PDS endpoint');
  return new URL(endpoint).origin;
}

export async function shareFiles(plugin: AtprotoSyncPlugin, root: TFile, selected: TFile[]): Promise<void> {
  if (!plugin.settings.did) throw new Error('Connect an account before sharing');
  const did: string = plugin.settings.did;
  const client = await plugin.auth.getClient(did);
  const pds = await pdsOrigin(did, (await (await plugin.auth.getSession(did)).getTokenInfo()).aud);
  const keys = new Map<string, string>();
  const salt = plugin.settings.vault?.skey ?? plugin.app.vault.getName();
  for (const file of selected) {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', utf8(`${salt}\0${file.path}`)));
    keys.set(file.path, `obsidat-${toBase32Lower(digest).slice(0, 26)}`);
  }
  const assets = new Map<string, string>();
  const failures: string[] = [];
  let published = 0;
  const viewer = (file: TFile) => `${VIEWER_URL}/f/${encodeURIComponent(did)}/${keys.get(file.path)}`;
  async function publish(file: TFile, bytes: Uint8Array, mime: `${string}/${string}`): Promise<void> {
    const blob = (await client.uploadBlob(bytes, { encoding: mime })).body.blob;
    await client.put(blue.zio.atfile.upload.main, {
      blob, createdAt: asDatetimeString(new Date().toISOString()), checksum: { algo: 'sha256', hash: await sha256Hex(bytes) },
      file: { name: file.extension.toLowerCase() === 'md' ? `${file.basename}.html` : file.name, mimeType: mime, size: bytes.length, modifiedAt: asDatetimeString(new Date(file.stat.mtime).toISOString()) },
      finger: { $type: 'blue.zio.atfile.finger#machine', app: 'atproto-obsidian-sync', os: Platform.isMobile ? 'mobile' : 'desktop' },
    }, { rkey: keys.get(file.path)! });
    plugin.settings.shares[file.path] = { rkey: keys.get(file.path)!, uri: viewer(file) };
    await plugin.saveSettings();
    published++;
    if (file.extension.toLowerCase() !== 'md') assets.set(file.path, `${pds}/xrpc/com.atproto.sync.getBlob?${new URLSearchParams({ did, cid: getBlobCid(blob).toString() })}`);
  }
  for (const file of selected.filter(file => file.extension.toLowerCase() !== 'md')) {
    try { await publish(file, new Uint8Array(await plugin.app.vault.readBinary(file)), mimeFor(file.path)); }
    catch (error) { console.warn('Sharing failed', file.path, error); failures.push(file.path); }
  }
  for (const file of selected.filter(file => file.extension.toLowerCase() === 'md')) {
    try {
      const html = await renderNote(plugin.app, file, {
        note: (target, subpath) => keys.has(target.path) && (target.extension.toLowerCase() === 'md' || assets.has(target.path)) ? `${viewer(target)}${subpath}` : null,
        asset: target => assets.get(target.path) ?? null,
      });
      await publish(file, utf8(html), 'text/html');
    } catch (error) { console.warn('Sharing failed', file.path, error); failures.push(file.path); }
  }
  if (keys.has(root.path) && !failures.includes(root.path) && plugin.settings.shares[root.path]) {
    const url = viewer(root);
    if (root.extension.toLowerCase() === 'md') await plugin.app.fileManager.processFrontMatter(root, fm => { fm['share-url'] = url; });
    await navigator.clipboard.writeText(url);
    new Notice(`Shared ${published} files. Link copied.`);
  } else new Notice(`Shared ${published} files; the root was not published.`);
  if (failures.length) new Notice(`Failed to share: ${failures.join(', ')}`, 10000);
}

export async function unshareFile(plugin: AtprotoSyncPlugin, path: string): Promise<void> {
  const share = plugin.settings.shares[path];
  if (!share) { new Notice('This file is not shared'); return; }
  const did = plugin.settings.did;
  if (!did) throw new Error('Connect an account before unsharing');
  await (await plugin.auth.getClient(did)).delete(blue.zio.atfile.upload.main, { rkey: share.rkey });
  delete plugin.settings.shares[path];
  await plugin.saveSettings();
  const file = plugin.app.vault.getFileByPath(path);
  if (file?.extension.toLowerCase() === 'md') await plugin.app.fileManager.processFrontMatter(file, fm => { delete fm['share-url']; });
  new Notice(`Unshared ${path}`);
}
