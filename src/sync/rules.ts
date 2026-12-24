export function isSyncable(path: string, s: { excludedFolders: string[]; maxFileBytes: number }, size: number): boolean {
  return size <= s.maxFileBytes &&
    !path.split('/').some(segment => segment.startsWith('.')) &&
    !s.excludedFolders.some(folder => path.startsWith(`${folder}/`));
}
