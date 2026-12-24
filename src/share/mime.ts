const types: Record<string, `${string}/${string}`> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', svg: 'image/svg+xml',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4', mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime',
  pdf: 'application/pdf', json: 'application/json', txt: 'text/plain', css: 'text/css', csv: 'text/csv', md: 'text/markdown', html: 'text/html',
};
export function mimeFor(path: string): `${string}/${string}` {
  return types[path.split('.').pop()?.toLowerCase() ?? ''] ?? 'application/octet-stream';
}
