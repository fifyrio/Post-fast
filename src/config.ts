import 'dotenv/config';

export interface TikTokConfig {
  clientKey: string;
  clientSecret: string;
  redirectUri: string;
  scopes: string;
  tokenDir: string;
  apiBaseUrl: string;
  authBaseUrl: string;
}

export interface Config {
  tiktok?: TikTokConfig;
}

export function loadConfig(): Config {
  return {
    tiktok: loadTikTok(),
  };
}

function loadTikTok(): TikTokConfig | undefined {
  const clientKey = process.env.TIKTOK_CLIENT_KEY?.trim();
  const clientSecret = process.env.TIKTOK_CLIENT_SECRET?.trim();
  if (!clientKey || !clientSecret) {
    return undefined;
  }
  return {
    clientKey,
    clientSecret,
    redirectUri: process.env.TIKTOK_REDIRECT_URI?.trim() || 'http://localhost:5174/callback',
    scopes: process.env.TIKTOK_SCOPES?.trim() || 'user.info.basic,video.upload',
    tokenDir: process.env.TIKTOK_TOKEN_DIR?.trim() || `${process.env.HOME ?? '.'}/.tiktok-tokens`,
    apiBaseUrl: 'https://open.tiktokapis.com',
    authBaseUrl: 'https://www.tiktok.com',
  };
}

export function requireTikTok(cfg: Config): TikTokConfig {
  if (!cfg.tiktok) {
    throw new Error(
      'TikTok upload requested but env is incomplete. Required: ' +
        'TIKTOK_CLIENT_KEY, TIKTOK_CLIENT_SECRET. Copy .env.example to .env and fill it in.'
    );
  }
  return cfg.tiktok;
}
