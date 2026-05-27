import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomBytes, createHash } from 'node:crypto';
import { URL } from 'node:url';
import type { TikTokConfig } from '../config.ts';
import { TikTokError, type TikTokAuthTokenResponse, type TikTokTokenRecord } from './types.ts';
import { TikTokTokenStore } from './token-store.ts';

const TOKEN_ENDPOINT = 'https://open.tiktokapis.com/v2/oauth/token/';
const AUTHORIZE_ENDPOINT = 'https://www.tiktok.com/v2/auth/authorize/';

/** Random state for CSRF + PKCE verifier. */
function generateStateAndVerifier(): { state: string; verifier: string; challenge: string } {
  const state = randomBytes(16).toString('hex');
  const verifier = base64urlEncode(randomBytes(32));
  const challenge = base64urlEncode(createHash('sha256').update(verifier).digest());
  return { state, verifier, challenge };
}

function base64urlEncode(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function buildAuthorizeUrl(cfg: TikTokConfig, state: string, codeChallenge: string): string {
  const url = new URL(AUTHORIZE_ENDPOINT);
  url.searchParams.set('client_key', cfg.clientKey);
  url.searchParams.set('scope', cfg.scopes);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('redirect_uri', cfg.redirectUri);
  url.searchParams.set('state', state);
  url.searchParams.set('code_challenge', codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  return url.toString();
}

interface CallbackResult {
  code: string;
  state: string;
}

/**
 * Spin up a one-shot local HTTP server on the redirect URI's port to capture the OAuth callback.
 * Resolves with the auth code once received; rejects on timeout or state mismatch.
 */
function waitForCallback(redirectUri: string, expectedState: string, timeoutMs = 300_000): Promise<CallbackResult> {
  const url = new URL(redirectUri);
  const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
  const pathname = url.pathname || '/callback';

  return new Promise<CallbackResult>((resolve, reject) => {
    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      if (!req.url) {
        res.writeHead(400);
        res.end('No URL');
        return;
      }
      const reqUrl = new URL(req.url, `http://localhost:${port}`);
      if (reqUrl.pathname !== pathname) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const code = reqUrl.searchParams.get('code');
      const state = reqUrl.searchParams.get('state');
      const error = reqUrl.searchParams.get('error');
      if (error) {
        res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<h1>TikTok error</h1><p>${escapeHtml(error)}</p>`);
        server.close();
        reject(new TikTokError(`OAuth error: ${error}`));
        return;
      }
      if (!code || !state) {
        res.writeHead(400);
        res.end('Missing code/state');
        return;
      }
      if (state !== expectedState) {
        res.writeHead(400);
        res.end('State mismatch');
        server.close();
        reject(new TikTokError('OAuth state mismatch — possible CSRF'));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(
        '<h1>TikTok auth complete</h1><p>You can close this tab and return to the terminal.</p>'
      );
      server.close();
      resolve({ code, state });
    });

    const timer = setTimeout(() => {
      server.close();
      reject(new TikTokError(`OAuth callback timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    server.on('close', () => clearTimeout(timer));

    server.listen(port, '127.0.0.1', () => {
      // Listening — caller should open the browser now.
    });
    server.on('error', (err) => {
      clearTimeout(timer);
      reject(new TikTokError(`Failed to bind callback server: ${err.message}`));
    });
  });
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => {
    switch (c) {
      case '&': return '&amp;';
      case '<': return '&lt;';
      case '>': return '&gt;';
      case '"': return '&quot;';
      case "'": return '&#39;';
      default: return c;
    }
  });
}

async function exchangeCodeForToken(
  cfg: TikTokConfig,
  code: string,
  codeVerifier: string
): Promise<TikTokAuthTokenResponse> {
  const body = new URLSearchParams({
    client_key: cfg.clientKey,
    client_secret: cfg.clientSecret,
    code,
    grant_type: 'authorization_code',
    redirect_uri: cfg.redirectUri,
    code_verifier: codeVerifier,
  });

  const res = await fetch(TOKEN_ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Cache-Control': 'no-cache',
    },
    body: body.toString(),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new TikTokError(`Token exchange HTTP ${res.status}: ${text.slice(0, 500)}`, res.status, undefined, text);
  }
  let parsed: TikTokAuthTokenResponse & { error?: string; error_description?: string };
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new TikTokError(`Token exchange returned non-JSON: ${text.slice(0, 500)}`);
  }
  if (parsed.error) {
    throw new TikTokError(`Token exchange error: ${parsed.error} ${parsed.error_description ?? ''}`);
  }
  if (!parsed.access_token || !parsed.refresh_token || !parsed.open_id) {
    throw new TikTokError(`Token exchange missing fields: ${text.slice(0, 500)}`);
  }
  return parsed;
}

async function refreshAccessToken(cfg: TikTokConfig, refreshToken: string): Promise<TikTokAuthTokenResponse> {
  const body = new URLSearchParams({
    client_key: cfg.clientKey,
    client_secret: cfg.clientSecret,
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
  });
  const res = await fetch(TOKEN_ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Cache-Control': 'no-cache',
    },
    body: body.toString(),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new TikTokError(`Refresh HTTP ${res.status}: ${text.slice(0, 500)}`, res.status, undefined, text);
  }
  let parsed: TikTokAuthTokenResponse & { error?: string; error_description?: string };
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new TikTokError(`Refresh returned non-JSON: ${text.slice(0, 500)}`);
  }
  if (parsed.error) {
    throw new TikTokError(`Refresh error: ${parsed.error} ${parsed.error_description ?? ''}`);
  }
  return parsed;
}

function toRecord(resp: TikTokAuthTokenResponse): TikTokTokenRecord {
  const now = Date.now();
  return {
    openId: resp.open_id,
    accessToken: resp.access_token,
    refreshToken: resp.refresh_token,
    scope: resp.scope,
    expiresAt: now + resp.expires_in * 1000,
    refreshExpiresAt: now + resp.refresh_expires_in * 1000,
    tokenType: resp.token_type,
    savedAt: new Date(now).toISOString(),
  };
}

/**
 * Run interactive OAuth login. Prints the authorize URL the user must open in a browser.
 * Returns the persisted token record once the callback completes.
 */
export async function runLoginFlow(cfg: TikTokConfig): Promise<TikTokTokenRecord> {
  const { state, verifier, challenge } = generateStateAndVerifier();
  const authorizeUrl = buildAuthorizeUrl(cfg, state, challenge);

  console.log('🔗 Open this URL in your browser to authorize:');
  console.log('   ' + authorizeUrl);
  console.log('   (waiting for callback on ' + cfg.redirectUri + ' ...)');

  const callback = waitForCallback(cfg.redirectUri, state);
  const { code } = await callback;
  const tokenResp = await exchangeCodeForToken(cfg, code, verifier);
  const record = toRecord(tokenResp);

  const store = new TikTokTokenStore(cfg.tokenDir);
  await store.save(record);
  return record;
}

/** Refresh threshold — refresh if access token expires in less than this. */
const REFRESH_BUFFER_MS = 60 * 1000;

/**
 * Get a valid access token, refreshing if needed. Throws if no record exists or refresh token expired.
 */
export async function getValidAccessToken(
  cfg: TikTokConfig,
  openId?: string
): Promise<TikTokTokenRecord> {
  const store = new TikTokTokenStore(cfg.tokenDir);
  const record = openId ? await store.get(openId) : await store.getDefault();
  if (!record) {
    throw new TikTokError(
      `No saved TikTok token${openId ? ` for openId=${openId}` : ''}. Run \`pnpm tiktok:login\` first.`
    );
  }

  const now = Date.now();
  if (record.expiresAt - now > REFRESH_BUFFER_MS) {
    return record;
  }
  if (record.refreshExpiresAt <= now) {
    throw new TikTokError(
      `TikTok refresh token expired for openId=${record.openId}. Re-run \`pnpm tiktok:login\`.`
    );
  }

  const refreshed = await refreshAccessToken(cfg, record.refreshToken);
  const newRecord: TikTokTokenRecord = {
    ...toRecord(refreshed),
    // TikTok may not always return the same open_id on refresh — preserve it.
    openId: record.openId,
  };
  await store.save(newRecord);
  return newRecord;
}
