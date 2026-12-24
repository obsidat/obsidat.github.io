import { Client } from '@atproto/lex';
import { BrowserOAuthClient, OAuthCallbackError, type OAuthClientMetadataInput, type OAuthSession } from '@atproto/oauth-client-browser';
import { Notice } from 'obsidian';
import { AUTH_CHANNEL, OAUTH_METADATA, OAUTH_REDIRECT_URI, OAUTH_SCOPE } from './constants';

type AuthMessage =
  | { kind: 'success'; state: string; did: string }
  | { kind: 'error'; state?: string; oauthState?: string; message: string };

type Pending = {
  state: string;
  oauthState?: string;
  resolve: (value: { did: string }) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  channel: BroadcastChannel;
};

/** Signing in deletes the account's previous session right before storing the new one. */
const SESSION_REPLACE_MS = 2000;

export class AtprotoAuth {
  private readonly client: BrowserOAuthClient;
  private pending?: Pending;
  private readonly sessions = new Map<string, Promise<OAuthSession>>();
  private readonly clients = new Map<string, Promise<Client>>();
  private readonly deletions = new Map<string, ReturnType<typeof setTimeout>>();
  onSignedOut: (did: string) => void = () => {};
  onSessionStored: (did: string) => void = () => {};

  constructor() {
    this.client = new BrowserOAuthClient({
      clientMetadata: OAUTH_METADATA as OAuthClientMetadataInput,
      handleResolver: 'https://bsky.social',
      // Both hooks also fire for changes made by other vault windows.
      onSessionDeleted: did => {
        this.forget(did);
        clearTimeout(this.deletions.get(did));
        this.deletions.set(did, setTimeout(() => {
          this.deletions.delete(did);
          this.onSignedOut(did);
        }, SESSION_REPLACE_MS));
      },
      onSessionUpdated: did => {
        clearTimeout(this.deletions.get(did));
        this.deletions.delete(did);
        this.onSessionStored(did);
      },
    });
  }

  signIn(handle: string): Promise<{ did: string }> {
    if (this.pending) throw new Error('Sign-in already in progress');
    const state = crypto.randomUUID();
    const channel = new BroadcastChannel(AUTH_CHANNEL);
    const result = new Promise<{ did: string }>((resolve, reject) => {
      const timer = setTimeout(() => this.finish(state, undefined, new Error('Sign-in timed out')), 5 * 60 * 1000);
      this.pending = { state, resolve, reject, timer, channel };
      channel.onmessage = (event: MessageEvent<AuthMessage>) => {
        const message = event.data;
        if (message?.kind === 'success') this.finish(message.state, message.did);
        else if (message?.kind === 'error' && this.matches(message.state, message.oauthState)) {
          this.finish(state, undefined, new Error(message.message));
        }
      };
    });
    void this.authorize(handle, state);
    return result;
  }

  private async authorize(handle: string, state: string): Promise<void> {
    try {
      const url = await this.client.authorize(handle, { scope: OAUTH_SCOPE, state });
      if (this.pending?.state === state) {
        this.pending.oauthState = url.searchParams.get('state') ?? undefined;
        window.open(url.href);
      }
    } catch (error) {
      this.finish(state, undefined, error instanceof Error ? error : new Error(String(error)));
    }
  }

  async handleCallback(params: Record<string, string>): Promise<void> {
    const { action: _action, ...rest } = params;
    const callbackParams = new URLSearchParams(rest);
    try {
      const { session, state } = await this.client.callback(callbackParams, { redirect_uri: OAUTH_REDIRECT_URI as `https://${string}` });
      if (!state) return;
      if (this.pending?.state === state) this.finish(state, session.sub);
      else this.broadcast({ kind: 'success', state, did: session.sub });
    } catch (error) {
      const state = error instanceof OAuthCallbackError ? error.state : undefined;
      const oauthState = callbackParams.get('state') ?? undefined;
      const message = error instanceof Error ? error.message : String(error);
      if (this.matches(state, oauthState)) this.finish(this.pending!.state, undefined, error instanceof Error ? error : new Error(message));
      else this.broadcast({ kind: 'error', state, oauthState, message });
      new Notice(`ATProto Sync: ${message}`);
    }
  }

  getSession(did: string): Promise<OAuthSession> {
    let session = this.sessions.get(did);
    if (!session) {
      session = this.client.restore(did).catch((error: unknown) => {
        if (this.sessions.get(did) === session) this.forget(did);
        throw error;
      });
      this.sessions.set(did, session);
    }
    return session;
  }

  getClient(did: string): Promise<Client> {
    let client = this.clients.get(did);
    if (!client) {
      client = this.getSession(did).then(session => new Client(session));
      this.clients.set(did, client);
    }
    return client;
  }

  async signOut(did: string): Promise<void> {
    try { await this.client.revoke(did); }
    finally { this.forget(did); }
  }

  async dispose(): Promise<void> {
    if (this.pending) this.finish(this.pending.state, undefined, new Error('Sign-in cancelled'));
    for (const timer of this.deletions.values()) clearTimeout(timer);
    this.deletions.clear();
    await this.client[Symbol.asyncDispose]();
  }

  private forget(did: string): void {
    this.sessions.delete(did);
    this.clients.delete(did);
  }

  private matches(state?: string, oauthState?: string): boolean {
    // PAR redirects omit the SDK's generated state from the authorization URL.
    // If the SDK cannot recover app state, fail pending PAR attempts rather than
    // leave the initiating window waiting until timeout.
    return !!this.pending && ((!!state && this.pending.state === state) ||
      (!!oauthState && this.pending.oauthState === oauthState) ||
      (!state && !this.pending.oauthState));
  }

  private finish(state: string, did?: string, error?: Error): void {
    const pending = this.pending;
    if (!pending || pending.state !== state) return;
    this.pending = undefined;
    clearTimeout(pending.timer);
    pending.channel.close();
    if (error) pending.reject(error);
    else if (did) pending.resolve({ did });
  }

  private broadcast(message: AuthMessage): void {
    const channel = new BroadcastChannel(AUTH_CHANNEL);
    channel.postMessage(message);
    channel.close();
  }
}
