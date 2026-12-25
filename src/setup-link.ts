import { SETUP_URL } from './constants';
import { fromBase64, toBase64 } from './sync/bytes';
import { NEEDS_ENCRYPTION, type ConfigCategory } from './sync/config-rules';

/** What a new device needs to join a vault. It still has to sign in to the account itself. */
export interface SetupLink {
  did: string;
  handle?: string;
  /** Not called `vault` in the link: Obsidian uses that parameter to choose which local vault to open. */
  skey: string;
  key?: Uint8Array;
  config: ConfigCategory[];
}

/** Everything goes after the `#`, which browsers do not send to the server. */
export function setupUrl({ did, handle, skey, key, config }: SetupLink): string {
  const params = new URLSearchParams({ did, space: skey });
  if (handle) params.set('handle', handle);
  if (key) params.set('key', toBase64(key).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''));
  if (config.length) params.set('config', config.join(','));
  return `${SETUP_URL}?${params}`;
}

export function parseSetup(params: Partial<Record<string, string>>): SetupLink {
  const { did = '', space = '', handle, key, config = '' } = params;
  if (!/^did:[a-z]+:[\w.:%-]+$/.test(did) || !/^[a-z2-7]{16}$/.test(space) || (key && !/^[\w-]{43}$/.test(key))) {
    throw new Error('This setup link is incomplete. Scan the code again.');
  }
  const wanted = config.split(',');
  return {
    did, skey: space, ...(handle ? { handle } : {}),
    ...(key ? { key: fromBase64(key.replace(/-/g, '+').replace(/_/g, '/')) } : {}),
    config: (Object.keys(NEEDS_ENCRYPTION) as ConfigCategory[]).filter(category => wanted.includes(category)),
  };
}
