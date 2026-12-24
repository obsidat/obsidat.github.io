/** Whether every platform can create this path. Windows and Android refuse some names that others allow. */
export function isPortable(path: string): boolean {
  return path.split('/').every(name => name.length > 0 && !/[\\:<>"|?*\x00-\x1f\x7f]|[. ]$/.test(name));
}

export function isSyncable(path: string, s: { excludedFolders: string[]; maxFileBytes: number }, size: number): boolean {
  return size <= s.maxFileBytes &&
    !path.split('/').some(segment => segment.startsWith('.')) &&
    !s.excludedFolders.some(folder => path.startsWith(`${folder}/`));
}
