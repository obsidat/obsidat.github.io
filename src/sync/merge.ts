import { diff3Merge } from 'node-diff3';

export function isMergeable(path: string): boolean {
  return /\.(md|txt)$/i.test(path);
}

export function mergeText(base: string, local: string, remote: string): string | null {
  const blocks = diff3Merge(local.split(/(?<=\n)/), base.split(/(?<=\n)/), remote.split(/(?<=\n)/), { excludeFalseConflicts: true });
  let result = '';
  for (const block of blocks) {
    if (block.conflict) return null;
    result += block.ok.join('');
  }
  return result;
}

export function conflictCopyPath(path: string, deviceName: string, now: Date): string {
  const slash = path.lastIndexOf('/');
  const dot = path.lastIndexOf('.');
  const ext = dot > slash + 1 ? path.slice(dot) : '';
  const stem = ext ? path.slice(0, dot) : path;
  const pad = (n: number) => String(n).padStart(2, '0');
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}${pad(now.getMinutes())}`;
  return `${stem} (conflict ${deviceName} ${date})${ext}`;
}
