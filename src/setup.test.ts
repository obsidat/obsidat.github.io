import { beforeEach, describe, expect, it, vi } from 'vitest';
import type AtprotoSyncPlugin from './main';

const mocks = vi.hoisted(() => ({ choice: vi.fn(), passphrase: vi.fn(), listVaults: vi.fn(), canDecrypt: vi.fn(), notices: [] as string[] }));
vi.mock('obsidian', () => ({ Platform: {}, Notice: class { constructor(text: string) { mocks.notices.push(text); } } }));
vi.mock('./ui/connect', () => ({
  JoinVaultModal: class { openResult = mocks.choice; },
  PassphraseModal: class { openResult = mocks.passphrase; },
}));
vi.mock('./remote', () => ({ listVaults: mocks.listVaults, RemoteVault: class { canDecrypt = mocks.canDecrypt; } }));

import { currentSetupUrl, joinFromLink } from './setup';
import { parseSetup, setupUrl, type SetupLink } from './setup-link';
import { toBase64 } from './sync/bytes';
import { wrapVaultKey } from './sync/codec';

const did = 'did:plc:alice', skey = 'abcdefghij234567';
// Encodes to `+`, `/` and padding in plain base64.
const key = new Uint8Array(32).fill(0xfb).fill(0xff, 16);
const paramsOf = (url: string) => Object.fromEntries(new URLSearchParams(url.split('?')[1]));
const link: SetupLink = { did, handle: 'alice.test', skey, key, config: ['core', 'plugins'] };

describe('setup links', () => {
  it('round-trips, with everything after the #', () => {
    const url = setupUrl(link);
    expect(parseSetup(paramsOf(url))).toEqual(link);
    expect(new URL(url).search).toBe('');
    // Obsidian does not turn `+` into a space, and reads `vault` itself.
    expect(url).not.toContain('+');
    expect(paramsOf(url)).not.toHaveProperty('vault');
  });
  it('works without a key, handle or settings', () => {
    const plain: SetupLink = { did, skey, config: [] };
    expect(parseSetup(paramsOf(setupUrl(plain)))).toEqual(plain);
  });
  it('ignores unknown settings', () => expect(parseSetup({ did, space: skey, config: 'core,evil' }).config).toEqual(['core']));
  it.each([{}, { did }, { did: 'alice', space: skey }, { did, space: '../x' }, { did, space: skey, key: 'short' }])('rejects %j', params =>
    expect(() => parseSetup(params)).toThrow('incomplete'));
});

function setup(settings: Record<string, unknown> = {}) {
  const secrets = new Map<string, string>();
  const plugin = {
    app: {
      vault: { getName: () => 'Local', getFiles: () => [] },
      secretStorage: { setSecret: (id: string, value: string) => { secrets.set(id, value); }, getSecret: (id: string) => secrets.get(id) ?? null },
    },
    auth: { getSession: vi.fn(async () => ({})), getClient: vi.fn(async () => ({})), signIn: vi.fn(async () => ({ did })), signOut: vi.fn() },
    settings: { configSync: {}, ...settings } as Record<string, unknown>,
    saveSettings: vi.fn(), startEngine: vi.fn(),
  };
  return { plugin, secrets, join: () => joinFromLink(plugin as unknown as AtprotoSyncPlugin, paramsOf(setupUrl(link))) };
}

describe('joinFromLink', () => {
  beforeEach(async () => {
    mocks.notices.length = 0;
    mocks.choice.mockReset().mockResolvedValue(['core']);
    mocks.passphrase.mockReset().mockResolvedValue(null);
    mocks.canDecrypt.mockReset().mockResolvedValue(true);
    mocks.listVaults.mockReset().mockResolvedValue([{ skey, name: 'Notes', createdAt: '', encryption: await wrapVaultKey(key, 'passphrase') }]);
  });

  it('signs in and starts syncing without asking for the passphrase', async () => {
    const { plugin, secrets, join } = setup();
    await join();
    expect(plugin.auth.signIn).toHaveBeenCalledWith('alice.test');
    expect(mocks.passphrase).not.toHaveBeenCalled();
    expect([...secrets.values()]).toEqual([toBase64(key)]);
    expect(plugin.settings).toMatchObject({ did, vault: { skey, name: 'Notes', encrypted: true }, configSync: { core: true, plugins: false } });
    expect(plugin.startEngine).toHaveBeenCalledOnce();
  });

  it('does not sign in again when a session exists', async () => {
    const { plugin, join } = setup({ did });
    await join();
    expect(plugin.auth.signIn).not.toHaveBeenCalled();
    expect(plugin.startEngine).toHaveBeenCalledOnce();
  });

  it('changes nothing when declined', async () => {
    mocks.choice.mockResolvedValue(null);
    const { plugin, join } = setup();
    await join();
    expect(plugin.auth.signIn).not.toHaveBeenCalled();
    expect(plugin.saveSettings).not.toHaveBeenCalled();
  });

  it('leaves a vault that already syncs alone', async () => {
    const { plugin, join } = setup({ did, vault: { skey: 'other' } });
    await join();
    expect(mocks.choice).not.toHaveBeenCalled();
    expect(plugin.saveSettings).not.toHaveBeenCalled();
    expect(mocks.notices[0]).toContain('already syncs');
  });

  it('refuses a different account and drops its session', async () => {
    const { plugin, join } = setup();
    plugin.auth.signIn.mockResolvedValue({ did: 'did:plc:bob' });
    await expect(join()).rejects.toThrow('different account');
    expect(plugin.auth.signOut).toHaveBeenCalledWith('did:plc:bob');
    expect(plugin.settings.vault).toBeUndefined();
  });

  it('asks for the passphrase instead of trusting a key it cannot verify', async () => {
    mocks.canDecrypt.mockResolvedValue(false);
    const { plugin, secrets, join } = setup();
    await join();
    expect(mocks.passphrase).toHaveBeenCalledOnce();
    expect(secrets.size).toBe(0);
    expect(plugin.settings.vault).toBeUndefined();
    expect(plugin.startEngine).not.toHaveBeenCalled();
  });

  it('fails when the vault is not in the account', async () => {
    mocks.listVaults.mockResolvedValue([]);
    await expect(setup().join()).rejects.toThrow('no longer exists');
  });
});

describe('currentSetupUrl', () => {
  it('needs an unlocked vault', () => {
    const { plugin, secrets } = setup({ did, vault: { skey, name: 'Notes', encrypted: true }, configSync: { core: true, plugins: false } });
    const url = () => currentSetupUrl(plugin as unknown as AtprotoSyncPlugin);
    expect(url).toThrow('Unlock the vault');
    secrets.set(`obsidat-vault-key-${skey}`, toBase64(key));
    expect(parseSetup(paramsOf(url()))).toEqual({ did, skey, key, config: ['core'] });
    plugin.settings.vault = undefined;
    expect(url).toThrow('Set up a vault');
  });
});
