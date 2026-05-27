#!/usr/bin/env tsx
/**
 * One-shot OAuth login for TikTok Content Posting API.
 *
 * Usage:
 *   pnpm tiktok:login
 *
 * Steps:
 *   1. Reads TIKTOK_CLIENT_KEY / TIKTOK_CLIENT_SECRET from .env
 *   2. Prints the TikTok authorize URL
 *   3. Spins up a localhost callback server on TIKTOK_REDIRECT_URI's port
 *   4. After user authorizes, captures the code, exchanges for tokens, saves to disk
 */
import { loadConfig, requireTikTok } from '../src/config.ts';
import { runLoginFlow } from '../src/tiktok/auth.ts';

async function main(): Promise<void> {
  const cfg = loadConfig();
  const tt = requireTikTok(cfg);

  console.log('🔐 TikTok OAuth login');
  console.log(`   client_key:   ${tt.clientKey}`);
  console.log(`   redirect_uri: ${tt.redirectUri}`);
  console.log(`   scopes:       ${tt.scopes}`);
  console.log(`   token_dir:    ${tt.tokenDir}`);
  console.log('');

  const record = await runLoginFlow(tt);
  console.log('');
  console.log('✅ Login complete');
  console.log(`   open_id:           ${record.openId}`);
  console.log(`   scope:             ${record.scope}`);
  console.log(`   access expires:    ${new Date(record.expiresAt).toISOString()}`);
  console.log(`   refresh expires:   ${new Date(record.refreshExpiresAt).toISOString()}`);
  console.log(`   saved to:          ${tt.tokenDir}/${record.openId}.json`);
}

main().catch((err: unknown) => {
  console.error('❌ login failed:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
