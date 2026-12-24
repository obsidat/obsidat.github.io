<script lang="ts">
  import { onDestroy } from 'svelte';
  import DOMPurify from 'dompurify';
  import css from '../styles/obsidian.scss?inline';
  import { resolveActor, getUpload, getBlobBytes } from '../atproto';

  export let params: { actor: string; rkey: string };
  let host: HTMLDivElement;
  let title = '';
  let mime = '';
  let text = '';
  let objectUrl = '';
  let size = 0;
  let error = '';
  let loading = true;
  let generation = 0;
  let route = '';

  DOMPurify.addHook('afterSanitizeAttributes', node => {
    if (node.tagName?.toLowerCase() === 'a' && node.hasAttribute('href')) {
      const href = node.getAttribute('href') || '';
      if (!href.startsWith('https://obsidat.github.io/#/')) {
        node.setAttribute('rel', 'noopener noreferrer nofollow');
        node.setAttribute('target', '_blank');
      }
    }
  });

  async function load(actor: string, rkey: string) {
    const current = ++generation;
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = '';
    title = ''; text = ''; mime = ''; error = ''; loading = true;
    try {
      const { did, pds } = await resolveActor(actor);
      const upload = await getUpload(pds, did, rkey);
      const blob = await getBlobBytes(pds, did, upload.blob.ref.$link);
      const type = upload.file.mimeType.split(';')[0].trim().toLowerCase();
      const content = type.startsWith('text/') ? await blob.text() : '';
      if (current !== generation) return;
      title = upload.file.name.replace(/\.html$/i, '');
      document.title = title;
      mime = type;
      size = blob.size;
      if (type === 'text/html') {
        text = DOMPurify.sanitize(content, { USE_PROFILES: { html: true, svg: true, mathMl: true }, FORBID_TAGS: ['style'], FORBID_ATTR: ['style'] });
      } else if (type.startsWith('text/')) {
        text = content;
      } else {
        objectUrl = URL.createObjectURL(new Blob([blob], { type: type.startsWith('image/') || type.startsWith('audio/') || type.startsWith('video/') ? type : 'application/octet-stream' }));
      }
    } catch (e) {
      if (current === generation) error = e instanceof Error ? e.message : 'Could not load file';
    } finally {
      if (current === generation) loading = false;
    }
  }

  $: if (`${params.actor}/${params.rkey}` !== route) {
    route = `${params.actor}/${params.rkey}`;
    void load(params.actor, params.rkey);
  }
  $: if (host && mime === 'text/html' && !loading) {
    const shadow = host.shadowRoot || host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = css;
    const content = document.createElement('div');
    content.className = 'obsidian-root';
    content.innerHTML = text;
    shadow.replaceChildren(style, content);
  }
  onDestroy(() => {
    generation++;
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    DOMPurify.removeHook('afterSanitizeAttributes');
    document.title = 'ATProto Obsidian Sync';
  });
</script>

{#if loading}
  <p>Loading file…</p>
{:else if error}
  <p role="alert">{error}</p>
{:else}
  <h1>{title}</h1>
  {#if mime === 'text/html'}
    <div class="html-host" bind:this={host}></div>
  {:else if mime.startsWith('image/')}
    <img src={objectUrl} alt={title} />
  {:else if mime.startsWith('audio/')}
    <audio controls src={objectUrl}>Audio playback is not supported.</audio>
  {:else if mime.startsWith('video/')}
    <video controls src={objectUrl}>Video playback is not supported.</video>
  {:else if mime.startsWith('text/')}
    <pre>{text}</pre>
  {:else}
    <p>{size} bytes</p>
    <a href={objectUrl} download={title}>Download {title}</a>
  {/if}
{/if}

<style>
  .html-host { contain: layout paint; overflow: auto; }
  img, video { max-width: 100%; }
  pre { white-space: pre-wrap; overflow-wrap: anywhere; }
</style>
