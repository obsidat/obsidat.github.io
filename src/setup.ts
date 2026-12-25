import { Notice, type App } from 'obsidian';
import type AtprotoSyncPlugin from './main';
import { listVaults, RemoteVault, type RemoteVaultInfo } from './remote';
import { DEFAULT_SETTINGS, secretId } from './settings';
import { parseSetup, setupUrl } from './setup-link';
import { fromBase64, toBase64 } from './sync/bytes';
import { createCodec, unwrapVaultKey, WrongPassphraseError } from './sync/codec';
import { JoinVaultModal, PassphraseModal } from './ui/connect';

/** Ask for the passphrase and store the vault key. False if cancelled or wrong. */
export async function unlockVault(app: App, vault: RemoteVaultInfo): Promise<boolean> {
  if (!vault.encryption) return true;
  const passphrase = await new PassphraseModal(app, `Unlock ${vault.name}`).openResult();
  if (passphrase === null) return false;
  try {
    app.secretStorage.setSecret(secretId(vault.skey), toBase64(await unwrapVaultKey(vault.encryption, passphrase)));
    return true;
  } catch (error) {
    if (error instanceof WrongPassphraseError) { new Notice('Wrong passphrase'); return false; }
    throw error;
  }
}

/** The link that sets up another device with this device's vault and choices. */
export function currentSetupUrl({ app, settings: { did, handle, vault, configSync } }: AtprotoSyncPlugin): string {
  if (!did || !vault) throw new Error('Set up a vault on this device first');
  const secret = vault.encrypted ? app.secretStorage.getSecret(secretId(vault.skey)) : null;
  if (vault.encrypted && !secret) throw new Error('Unlock the vault on this device first');
  const config = Object.entries(configSync).filter(([, enabled]) => enabled).map(([category]) => category as keyof typeof configSync);
  return setupUrl({ did, handle, skey: vault.skey, config, ...(secret ? { key: fromBase64(secret) } : {}) });
}

/** Handle a setup link. Any website can open one, so nothing changes until the user agrees. */
export async function joinFromLink(plugin: AtprotoSyncPlugin, params: Partial<Record<string, string>>): Promise<void> {
  const link = parseSetup(params);
  const { app, auth, settings } = plugin;
  if (settings.vault) {
    new Notice(settings.vault.skey === link.skey
      ? 'ATProto Sync: this vault is already connected'
      : `ATProto Sync: “${app.vault.getName()}” already syncs with another vault. Open the new vault in Obsidian and try again.`, 10000);
    return;
  }
  const config = await new JoinVaultModal(app, {
    account: link.handle ?? link.did, localVault: app.vault.getName(), localFiles: app.vault.getFiles().length,
    encrypted: !!link.key, config: link.config,
  }).openResult();
  if (!config) return;

  const signedIn = settings.did === link.did && await auth.getSession(link.did).then(() => true, () => false);
  if (!signedIn) {
    const { did } = await auth.signIn(link.handle ?? link.did);
    if (did !== link.did) {
      if (did !== settings.did) await auth.signOut(did);
      throw new Error(`You signed in to a different account. Sign in as ${link.handle ?? link.did}.`);
    }
    settings.did = did;
    settings.handle = link.handle;
    await plugin.saveSettings();
  }

  const client = await auth.getClient(link.did);
  const vault = (await listVaults(client)).find(({ skey }) => skey === link.skey);
  if (!vault) throw new Error('The vault no longer exists in this account');
  // A wrong key would upload files that no other device can read, so check it against the vault before using it.
  if (vault.encryption && link.key && await new RemoteVault(client, link.did, link.skey).canDecrypt(createCodec(link.key))) {
    app.secretStorage.setSecret(secretId(link.skey), toBase64(link.key));
  } else if (!await unlockVault(app, vault)) return;

  settings.vault = { skey: vault.skey, name: vault.name, encrypted: !!vault.encryption };
  settings.configSync = { ...DEFAULT_SETTINGS.configSync, ...Object.fromEntries(config.map(category => [category, true])) };
  await plugin.saveSettings();
  await plugin.startEngine();
  new Notice(`ATProto Sync: connected to “${vault.name}”. Keep Obsidian open until the first sync finishes.`, 10000);
}
