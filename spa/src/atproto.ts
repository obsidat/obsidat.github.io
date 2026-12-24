export interface Upload {
  blob: { ref: { $link: string }; mimeType: string };
  file: { name: string; mimeType: string; modifiedAt: string; size: number };
  createdAt: string;
}

export async function resolveActor(actor: string): Promise<{ did: string; pds: string }> {
  let did = actor;
  if (!actor.startsWith('did:')) {
    const url = new URL('https://public.api.bsky.app/xrpc/com.atproto.identity.resolveHandle');
    url.searchParams.set('handle', actor);
    const response = await fetch(url);
    if (!response.ok) throw new Error('Unknown handle');
    did = (await response.json()).did;
    if (typeof did !== 'string') throw new Error('Unknown handle');
  }
  let documentUrl: string;
  if (did.startsWith('did:plc:')) {
    documentUrl = `https://plc.directory/${encodeURIComponent(did)}`;
  } else if (did.startsWith('did:web:')) {
    const parts = did.slice(8).split(':').map(decodeURIComponent);
    if (!parts[0] || parts.some(part => !part || part === '.' || part === '..' || /[/?#\\@]/.test(part))) throw new Error('Invalid did:web');
    const host = parts.shift()!;
    documentUrl = `https://${host}${parts.length ? '/' + parts.map(encodeURIComponent).join('/') + '/did.json' : '/.well-known/did.json'}`;
  } else {
    throw new Error('Unknown DID method');
  }
  const response = await fetch(documentUrl);
  if (!response.ok) throw new Error('Could not resolve DID');
  const doc = await response.json();
  if (doc.id !== did) throw new Error('DID document does not match actor');
  const endpoint = doc.service?.find((entry: { id?: string }) => entry.id?.endsWith('#atproto_pds'))?.serviceEndpoint;
  if (typeof endpoint !== 'string') throw new Error('DID document has no PDS');
  const pds = new URL(endpoint);
  if (pds.protocol !== 'https:' || pds.username || pds.password) throw new Error('Invalid PDS endpoint');
  return { did, pds: pds.href.replace(/\/$/, '') };
}

export async function getUpload(pds: string, did: string, rkey: string): Promise<Upload> {
  const url = new URL('/xrpc/com.atproto.repo.getRecord', pds);
  url.search = new URLSearchParams({ repo: did, collection: 'blue.zio.atfile.upload', rkey }).toString();
  const response = await fetch(url);
  if (!response.ok) throw new Error('Not found');
  const { value } = await response.json();
  if (typeof value?.blob?.ref?.$link !== 'string' || typeof value?.file?.name !== 'string' || typeof value?.file?.mimeType !== 'string') throw new Error('Invalid upload record');
  return value;
}

export async function getBlobBytes(pds: string, did: string, cid: string): Promise<Blob> {
  const url = new URL('/xrpc/com.atproto.sync.getBlob', pds);
  url.search = new URLSearchParams({ did, cid }).toString();
  const response = await fetch(url);
  if (!response.ok) throw new Error('Could not load file');
  return response.blob();
}
