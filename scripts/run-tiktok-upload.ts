#!/usr/bin/env tsx
/**
 * Upload a local video file to TikTok user inbox (draft).
 *
 * Usage:
 *   pnpm tiktok:upload --file <path> [--account <open_id>]
 *
 * After completion, the video appears in the user's TikTok app under
 * Inbox notifications → "Drafts" → ready for the user to finalize and publish.
 */
import { loadConfig, requireTikTok } from '../src/config.ts';
import { getValidAccessToken } from '../src/tiktok/auth.ts';
import { TikTokUploader } from '../src/tiktok/upload-inbox.ts';

function getArg(name: string): string | undefined {
  const idx = process.argv.indexOf(`--${name}`);
  if (idx === -1) return undefined;
  return process.argv[idx + 1];
}

async function main(): Promise<void> {
  const file = getArg('file');
  if (!file) {
    console.error('Usage: pnpm tiktok:upload --file <path/to/video.mp4> [--account <open_id>]');
    process.exit(1);
  }
  const account = getArg('account');

  const cfg = loadConfig();
  const tt = requireTikTok(cfg);

  const record = await getValidAccessToken(tt, account);
  console.log(`🔑 Using account: open_id=${record.openId}`);

  const uploader = new TikTokUploader(tt, record.accessToken);
  console.log(`📤 Uploading ${file} to TikTok inbox...`);

  const result = await uploader.uploadToInbox({
    videoPath: file,
    onProgress: (stage, detail) => {
      if (stage === 'init') {
        console.log(`   ▶ init   publish_id=${detail.publishId} plan=${JSON.stringify(detail.plan)}`);
      } else if (stage === 'chunk') {
        console.log(`   ▶ chunk  ${detail.index}/${detail.total} (${detail.bytes} bytes)`);
      } else if (stage === 'status') {
        console.log(`   ▶ status attempt=${detail.attempt} status=${detail.status}`);
      }
    },
  });

  console.log('');
  console.log('✅ Upload complete');
  console.log(`   publish_id:   ${result.publishId}`);
  console.log(`   final status: ${result.finalStatus}`);
  console.log('');
  console.log('Open the TikTok app → Inbox → Drafts to find the video and finalize publishing.');
}

main().catch((err: unknown) => {
  console.error('❌ upload failed:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
