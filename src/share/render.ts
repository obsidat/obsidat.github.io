import { Component, MarkdownRenderer, type App, type TFile } from 'obsidian';

export interface ShareLinks {
  note(file: TFile, subpath: string): string | null;
  asset(file: TFile): string | null;
}

function splitLink(link: string): [string, string] {
  const index = link.indexOf('#');
  return index < 0 ? [link, ''] : [link.slice(0, index), link.slice(index)];
}
function text(element: Element): void { element.replaceWith(document.createTextNode(element.textContent || element.getAttribute('src') || '')); }
function safeUrl(url: string): boolean {
  if (/^(mailto:|#)/i.test(url)) return true;
  try {
    const parsed = new URL(url);
    return (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
      !['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname.toLowerCase());
  } catch { return false; }
}

export async function renderNote(app: App, file: TFile, links: ShareLinks): Promise<string> {
  const component = new Component();
  const host = document.createElement('div'); host.style.display = 'none'; document.body.appendChild(host);
  component.load();
  async function render(current: TFile, chain: Set<string>): Promise<HTMLElement> {
    const div = document.createElement('div'); host.appendChild(div);
    await MarkdownRenderer.render(app, await app.vault.cachedRead(current), div, current.path, component);
    for (const embed of Array.from(div.querySelectorAll('span.internal-embed'))) {
      const source = embed.getAttribute('src') ?? '';
      const [path, subpath] = splitLink(source);
      const dest = app.metadataCache.getFirstLinkpathDest(path, current.path);
      if (!dest) { text(embed); continue; }
      if (dest.extension.toLowerCase() === 'md') {
        const url = links.note(dest, subpath);
        if (!url) { text(embed); continue; }
        if (chain.has(dest.path)) {
          const anchor = document.createElement('a'); anchor.href = url; anchor.textContent = dest.basename; embed.replaceWith(anchor);
        } else {
          const child = await render(dest, new Set([...chain, dest.path])); child.className = 'markdown-embed'; embed.replaceWith(child);
        }
      } else {
        const url = ['html', 'htm'].includes(dest.extension.toLowerCase()) ? links.note(dest, '') : links.asset(dest);
        if (!url) { text(embed); continue; }
        const ext = dest.extension.toLowerCase();
        const tag = ['png','jpg','jpeg','gif','webp','avif','svg'].includes(ext) ? 'img' : ['mp3','wav','ogg','m4a'].includes(ext) ? 'audio' : ['mp4','webm','mov'].includes(ext) ? 'video' : 'a';
        const el = document.createElement(tag);
        if (el instanceof HTMLAnchorElement) { el.href = url; el.textContent = dest.name; }
        else { el.src = url; if (el instanceof HTMLMediaElement) el.controls = true; }
        embed.replaceWith(el);
      }
    }
    for (const anchor of Array.from(div.querySelectorAll<HTMLAnchorElement>('a.internal-link'))) {
      const [path, subpath] = splitLink(anchor.getAttribute('data-href') ?? '');
      const dest = path ? app.metadataCache.getFirstLinkpathDest(path, current.path) : current;
      const url = dest && (['md', 'html', 'htm', 'svg'].includes(dest.extension.toLowerCase()) ? links.note(dest, subpath) : links.asset(dest));
      if (!url) { text(anchor); continue; }
      anchor.setAttribute('href', url); anchor.removeAttribute('data-href'); anchor.classList.remove('internal-link');
    }
    for (const img of Array.from(div.querySelectorAll<HTMLImageElement>('img[src]'))) {
      const src = img.getAttribute('src')!;
      if (/^(app:\/\/|capacitor:\/\/|http:\/\/localhost(?::\d+)?\/)/i.test(src)) {
        let name = ''; try { name = decodeURIComponent(new URL(src).pathname.split('/').pop() ?? ''); } catch { /* malformed URL */ }
        const dest = app.metadataCache.getFirstLinkpathDest(name, current.path);
        const url = dest && links.asset(dest);
        if (url) img.setAttribute('src', url); else img.remove();
      }
    }
    div.querySelectorAll('.copy-code-button, .frontmatter-container, .metadata-container, script, iframe, object, embed, base, link, style, form').forEach(el => el.remove());
    for (const el of Array.from(div.querySelectorAll('*'))) {
      for (const attr of Array.from(el.attributes)) {
        const name = attr.name.toLowerCase();
        if (name.startsWith('on') || name === 'srcset' || name === 'style' || name === 'data-href' || name === 'action' || name === 'formaction' || name === 'poster' || name === 'xlink:href') el.removeAttribute(attr.name);
        else if ((name === 'href' || name === 'src') && !safeUrl(attr.value)) el.removeAttribute(attr.name);
      }
    }
    return div;
  }
  try { return (await render(file, new Set([file.path]))).innerHTML; }
  finally { component.unload(); host.remove(); }
}
