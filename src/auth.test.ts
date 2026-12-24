import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Hooks = { onSessionDeleted(did: string): void; onSessionUpdated(did: string): void };
const sdk = vi.hoisted(() => ({ authorize: vi.fn(), callback: vi.fn(), state: '', hooks: undefined as unknown }));
vi.mock('@atproto/oauth-client-browser', () => ({
  BrowserOAuthClient: class {
    constructor(options: unknown) { sdk.hooks = options; }
    authorize = sdk.authorize;
    callback = sdk.callback;
  },
  OAuthCallbackError: class extends Error {
    constructor(_params: URLSearchParams, message: string, public state?: string) { super(message); }
  },
}));
vi.mock('obsidian', () => ({ Notice: class {} }));

import { OAuthCallbackError } from '@atproto/oauth-client-browser';
import { AtprotoAuth } from './auth';

class Channel {
  static channels = new Set<Channel>();
  onmessage?: (event: { data: unknown }) => void;
  constructor(_name: string) { Channel.channels.add(this); }
  postMessage(data: unknown) {
    for (const channel of Channel.channels) if (channel !== this) channel.onmessage?.({ data });
  }
  close() { Channel.channels.delete(this); }
}

describe('external OAuth callback', () => {
  beforeEach(() => {
    vi.stubGlobal('BroadcastChannel', Channel);
    vi.stubGlobal('window', { open: vi.fn() });
    Channel.channels.clear();
    sdk.authorize.mockReset();
    sdk.callback.mockReset();
    sdk.authorize.mockImplementation(async (_handle, options) => {
      sdk.state = options.state;
      return new URL('https://example.com/?state=server-state');
    });
  });

  it('resolves only the initiating window after a callback elsewhere', async () => {
    const initiating = new AtprotoAuth();
    const other = new AtprotoAuth();
    const result = initiating.signIn('alice.test');
    await vi.waitFor(() => expect(window.open).toHaveBeenCalled());
    sdk.callback.mockResolvedValue({ session: { sub: 'did:plc:alice' }, state: sdk.state });
    await other.handleCallback({ action: 'atproto-sync-oauth', state: 'server-state', code: 'code' });
    await expect(result).resolves.toEqual({ did: 'did:plc:alice' });
  });

  it('rejects the initiating window when a callback elsewhere fails without app state', async () => {
    sdk.authorize.mockResolvedValue(new URL('https://example.com/?request_uri=par-request'));
    const initiating = new AtprotoAuth();
    const other = new AtprotoAuth();
    const result = initiating.signIn('alice.test');
    const rejected = expect(result).rejects.toThrow('Unknown authorization session');
    await vi.waitFor(() => expect(window.open).toHaveBeenCalled());
    sdk.callback.mockRejectedValue(new OAuthCallbackError(new URLSearchParams(), 'Unknown authorization session'));
    await other.handleCallback({ state: 'server-state', error: 'access_denied' });
    await rejected;
  });
});

describe('session deletion', () => {
  const did = 'did:plc:alice';
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('does not report signed out when sign-in replaces the session', () => {
    const auth = new AtprotoAuth();
    auth.onSignedOut = vi.fn();
    auth.onSessionStored = vi.fn();
    const hooks = sdk.hooks as Hooks;
    hooks.onSessionDeleted(did);
    hooks.onSessionUpdated(did);
    vi.runAllTimers();
    expect(auth.onSignedOut).not.toHaveBeenCalled();
    expect(auth.onSessionStored).toHaveBeenCalledWith(did);
  });

  it('reports one sign-out when the session is really gone', () => {
    const auth = new AtprotoAuth();
    auth.onSignedOut = vi.fn();
    const hooks = sdk.hooks as Hooks;
    hooks.onSessionDeleted(did);
    hooks.onSessionDeleted(did);
    hooks.onSessionUpdated('did:plc:bob');
    vi.runAllTimers();
    expect(auth.onSignedOut).toHaveBeenCalledTimes(1);
    expect(auth.onSignedOut).toHaveBeenCalledWith(did);
  });
});
