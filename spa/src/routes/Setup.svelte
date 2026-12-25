<script lang="ts">
  import { querystring } from 'svelte-spa-router';

  const REPO = 'obsidat/obsidat.github.io';
  const starterVault = `https://github.com/${REPO}/releases/latest/download/starter-vault.zip`;

  document.title = 'Set up ATProto Sync';
  // Checked in full by the plugin. This only tells a scanned code from a page opened by hand.
  $: params = new URLSearchParams($querystring);
  $: valid = params.has('did') && params.has('space');
</script>

<h1>Set up this device</h1>

{#if valid}
  <p>This connects Obsidian on this device to the synced vault of <strong>{params.get('handle') ?? params.get('did')}</strong>. Keep this page open until you are done.</p>

  <h2>1. Install the plugin</h2>
  <p>You need <a href="https://obsidian.md/download" target="_blank" rel="noopener noreferrer">Obsidian</a> first. If ATProto Sync is already installed, skip to step 2.</p>

  <h3>With BRAT</h3>
  <p>Best for phones and tablets. BRAT is a plugin that also keeps ATProto Sync up to date.</p>
  <ol>
    <li>Create a new, empty vault in Obsidian.</li>
    <li>In Settings → Community plugins, turn on community plugins.</li>
    <li><a href="obsidian://show-plugin?id=obsidian42-brat">Open BRAT in Obsidian</a>, then install and enable it.</li>
    <li><a href="obsidian://brat?plugin={REPO}">Add ATProto Sync</a>, choose the latest version and confirm.</li>
  </ol>

  <h3>With a ready-made vault</h3>
  <p>Quicker on a computer. It is an empty vault with the plugin already in it.</p>
  <ol>
    <li><a href={starterVault}>Download the vault</a> and unzip it where you want to keep your notes. You can rename the folder.</li>
    <li>In Obsidian, choose “Open folder as vault” and select the folder.</li>
    <li>When asked, choose to trust the author and enable plugins.</li>
  </ol>

  <h2>2. Connect</h2>
  <p>With the new vault open in Obsidian:</p>
  <p><a class="button" href="obsidian://atproto-sync-setup?{$querystring}">Connect in Obsidian</a></p>
  <p>Obsidian asks what to sync and has you sign in. If nothing happens, or Obsidian restarts partway, open the vault again and press the button once more.</p>

  <p class="note">The address of this page works like a key to your vault. Do not share it, and close the page when you are done.</p>
{:else}
  <p>On a device that already syncs, open the settings of ATProto Sync in Obsidian and choose “Set up another device”. Then copy the link and open it on this device, or scan the code with a phone or tablet.</p>
{/if}

<style>
  .button {
    display: inline-block;
    padding: 0.75em 1.5em;
    border-radius: 6px;
    background: var(--text-accent);
    color: #fff;
    text-decoration: none;
  }
  li { margin: 0.5em 0; }
  .note { color: var(--text-muted); }
</style>
