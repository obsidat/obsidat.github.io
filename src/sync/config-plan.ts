import { fromUtf8, utf8 } from './bytes';
import { configUnit, type ConfigScope } from './config-rules';
import type { Action, BaseEntry, LocalFile, RemoteFile } from './planner';

/** Files changed this recently may belong to an install or update that is still being written. */
export const SETTLE_MS = 10_000;

interface Files { local: Map<string, LocalFile>; remote: Map<string, RemoteFile>; base: Map<string, BaseEntry> }

const sendsLocal = ({ kind }: Action) => kind === 'upload' || kind === 'deleteRemote';
const takesRemote = ({ kind }: Action) => kind === 'download' || kind === 'deleteLocal';

/** Settle config actions per unit, so that a plugin or theme never mixes files from two versions. Leaves no config conflicts. */
export function planConfig(actions: Action[], files: Files, scope: ConfigScope, now: number): Action[] {
  const result: Action[] = [];
  const units = new Map<string, Action[]>();
  for (const action of actions) {
    const unit = configUnit(action.path, scope);
    if (unit === null) { result.push(action); continue; }
    const group = units.get(unit);
    if (group) group.push(action); else units.set(unit, [action]);
  }
  for (const [unit, group] of units) result.push(...planUnit(unit, group, files, scope, now));
  return result;
}

function planUnit(unit: string, group: Action[], { local, remote, base }: Files, scope: ConfigScope, now: number): Action[] {
  const localFiles = [...local.values()].filter(file => configUnit(file.path, scope) === unit);
  const remoteFiles = [...remote.values()].filter(file => configUnit(file.path, scope) === unit);
  const conflicts = group.filter(action => action.kind === 'conflict');
  const contested = conflicts.length > 0 || (group.some(sendsLocal) && group.some(takesRemote));
  const isFolder = !local.has(unit) && !remote.has(unit) && !base.has(unit);

  if (isFolder && localFiles.some(file => Math.abs(now - file.mtime) < SETTLE_MS)) {
    return group.filter(action => action.kind === 'adopt' || action.kind === 'forget' || (!contested && takesRemote(action)));
  }
  // Part of a plugin is never a version worth sending, but a partial download must be able to finish.
  if (isFolder && unit.startsWith(`${scope.configDir}/plugins/`) && localFiles.length > 0 &&
      !(local.has(`${unit}/manifest.json`) && local.has(`${unit}/main.js`))) {
    return group.filter(action => !sendsLocal(action)).map(action => action.kind === 'conflict' ? { kind: 'download', path: action.path } : action);
  }
  if (!contested) return group;

  // On first sync the remote version wins, so that the defaults of a new install cannot replace real settings.
  // After that the newest version wins.
  const firstSync = conflicts.some(({ path }) => !base.has(path)) || !group.some(({ path }) => base.has(path));
  const newest = (list: { mtime: number }[]) => Math.max(...list.map(file => file.mtime));
  const remoteWins = firstSync || newest(remoteFiles) > newest(localFiles);
  return group.map((action): Action => {
    const { kind, path } = action;
    if (kind === 'adopt' || kind === 'forget') return action;
    if (remoteWins) return { kind: remote.has(path) ? 'download' : 'deleteLocal', path };
    return { kind: local.has(path) ? 'upload' : 'deleteRemote', path };
  });
}

/** Add a plugin to a downloaded community-plugins.json, so that syncing the list cannot switch sync off. */
export function keepPluginEnabled(list: Uint8Array, pluginId: string): Uint8Array {
  const ids: unknown = JSON.parse(fromUtf8(list));
  if (!Array.isArray(ids)) throw new Error('Invalid community plugin list');
  return ids.includes(pluginId) ? list : utf8(JSON.stringify([...ids, pluginId], null, 2));
}
