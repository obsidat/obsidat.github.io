import metadata from '../spa/public/oauth-client-metadata.json';

export const OAUTH_METADATA = metadata;
export const OAUTH_SCOPE = metadata.scope;
export const OAUTH_REDIRECT_URI = metadata.redirect_uris[0];
export const PROTOCOL_ACTION = 'atproto-sync-oauth';
export const SETUP_ACTION = 'atproto-sync-setup';
export const VIEWER_URL = 'https://obsidat.github.io/#';
export const SETUP_URL = `${VIEWER_URL}/setup`;
export const AUTH_CHANNEL = 'atproto-obsidian-sync-auth';
