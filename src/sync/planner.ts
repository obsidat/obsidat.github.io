export interface LocalFile { path: string; hash: string; size: number; mtime: number }
export interface RemoteFile { rkey: string; cid: string; blobCid: string; path: string; hash: string; size: number; mtime: number }
export interface BaseEntry { rkey: string; hash: string }
export type Action =
  | { kind: 'upload'; path: string }
  | { kind: 'download'; path: string }
  | { kind: 'deleteLocal'; path: string }
  | { kind: 'deleteRemote'; path: string }
  | { kind: 'conflict'; path: string }
  | { kind: 'adopt'; path: string }
  | { kind: 'forget'; path: string };

export function planSync(i: { local: Map<string, LocalFile>; remote: Map<string, RemoteFile>; base: Map<string, BaseEntry> }): Action[] {
  const paths = new Set([...i.local.keys(), ...i.remote.keys(), ...i.base.keys()]);
  const actions: Action[] = [];
  for (const path of [...paths].sort()) {
    const l = i.local.get(path), r = i.remote.get(path), b = i.base.get(path);
    let kind: Action['kind'] | undefined;
    if (!l && !r) { if (b) kind = 'forget'; }
    else if (l && !r) kind = b && l.hash === b.hash ? 'deleteLocal' : 'upload';
    else if (!l && r) kind = b && r.hash === b.hash ? 'deleteRemote' : 'download';
    else if (l && r) {
      if (l.hash === r.hash) { if (b?.hash !== l.hash) kind = 'adopt'; }
      else if (!b) kind = 'conflict';
      else if (l.hash === b.hash) kind = 'download';
      else if (r.hash === b.hash) kind = 'upload';
      else kind = 'conflict';
    }
    if (kind) actions.push({ kind, path });
  }
  return actions;
}
