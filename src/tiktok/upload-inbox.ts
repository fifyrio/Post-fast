import { open, stat } from 'node:fs/promises';
import path from 'node:path';
import type { TikTokConfig } from '../config.ts';
import {
  TikTokError,
  type ChunkPlan,
  type TikTokInboxInitResponse,
  type TikTokPublishStatusResponse,
} from './types.ts';

/**
 * TikTok Content Posting API — upload video to user's draft inbox (FILE_UPLOAD mode).
 *
 * Flow:
 *   1. POST /v2/post/publish/inbox/video/init/  →  upload_url + publish_id
 *   2. PUT chunks to upload_url with Content-Range
 *   3. Poll /v2/post/publish/status/fetch/  until status === SEND_TO_USER_INBOX
 *
 * After SEND_TO_USER_INBOX the video appears in the user's TikTok app under
 * Inbox → Drafts, ready for the user to finalize captions/hashtags/settings.
 *
 * Reference: https://developers.tiktok.com/doc/content-posting-api-reference-upload-video
 */

// TikTok requires:
//   - 5 MB ≤ chunk_size ≤ 64 MB (except last)
//   - total_chunk_count = ceil(video_size / chunk_size)
//   - For very small videos: chunk_size = video_size, total_chunk_count = 1
const MIN_CHUNK = 5 * 1024 * 1024;
const MAX_CHUNK = 64 * 1024 * 1024;
const DEFAULT_CHUNK = 10 * 1024 * 1024;

export function planChunks(videoSize: number): ChunkPlan {
  if (videoSize <= 0) throw new TikTokError(`Invalid video size: ${videoSize}`);
  if (videoSize < MIN_CHUNK) {
    return { chunkSize: videoSize, totalChunks: 1, videoSize };
  }
  const chunkSize = Math.min(DEFAULT_CHUNK, MAX_CHUNK);
  const totalChunks = Math.ceil(videoSize / chunkSize);
  return { chunkSize, totalChunks, videoSize };
}

export interface InitInboxResult {
  publishId: string;
  uploadUrl: string;
  plan: ChunkPlan;
}

export interface UploadInboxOptions {
  videoPath: string;
  onProgress?: (stage: 'init' | 'chunk' | 'status', detail: Record<string, unknown>) => void;
  /** Max poll attempts for status. Default 60 → ~10 min at 10s interval. */
  maxStatusAttempts?: number;
  /** Status poll interval ms. Default 10_000. */
  statusIntervalMs?: number;
}

export interface UploadInboxResult {
  publishId: string;
  finalStatus: string;
}

export class TikTokUploader {
  constructor(
    private readonly cfg: TikTokConfig,
    private readonly accessToken: string
  ) {}

  async uploadToInbox(opts: UploadInboxOptions): Promise<UploadInboxResult> {
    const absPath = path.resolve(opts.videoPath);
    const fileStat = await stat(absPath);
    if (!fileStat.isFile()) {
      throw new TikTokError(`Not a file: ${absPath}`);
    }
    const init = await this.initInboxUpload(fileStat.size, opts.onProgress);
    await this.uploadChunks(absPath, init, opts.onProgress);

    const finalStatus = await this.pollStatus(
      init.publishId,
      opts.onProgress,
      opts.maxStatusAttempts ?? 60,
      opts.statusIntervalMs ?? 10_000
    );
    return { publishId: init.publishId, finalStatus };
  }

  private async initInboxUpload(
    videoSize: number,
    onProgress?: UploadInboxOptions['onProgress']
  ): Promise<InitInboxResult> {
    const plan = planChunks(videoSize);
    const url = `${this.cfg.apiBaseUrl}/v2/post/publish/inbox/video/init/`;
    const body = {
      source_info: {
        source: 'FILE_UPLOAD',
        video_size: plan.videoSize,
        chunk_size: plan.chunkSize,
        total_chunk_count: plan.totalChunks,
      },
    };
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8',
      },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    if (!res.ok) {
      throw new TikTokError(`inbox init HTTP ${res.status}: ${text.slice(0, 500)}`, res.status, undefined, text);
    }
    let parsed: TikTokInboxInitResponse;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new TikTokError(`inbox init non-JSON: ${text.slice(0, 500)}`);
    }
    if (parsed.error && parsed.error.code !== 'ok') {
      throw new TikTokError(
        `inbox init error: ${parsed.error.code} ${parsed.error.message}`,
        res.status,
        parsed.error.log_id,
        text
      );
    }
    if (!parsed.data?.publish_id || !parsed.data?.upload_url) {
      throw new TikTokError(`inbox init missing data fields: ${text.slice(0, 500)}`);
    }
    onProgress?.('init', { publishId: parsed.data.publish_id, plan });
    return { publishId: parsed.data.publish_id, uploadUrl: parsed.data.upload_url, plan };
  }

  private async uploadChunks(
    absPath: string,
    init: InitInboxResult,
    onProgress?: UploadInboxOptions['onProgress']
  ): Promise<void> {
    const handle = await open(absPath, 'r');
    try {
      const { chunkSize, totalChunks, videoSize } = init.plan;
      for (let i = 0; i < totalChunks; i++) {
        const start = i * chunkSize;
        const end = Math.min(start + chunkSize, videoSize) - 1;
        const length = end - start + 1;
        const buf = Buffer.alloc(length);
        await handle.read(buf, 0, length, start);

        const headers: Record<string, string> = {
          'Content-Type': 'video/mp4',
          'Content-Length': String(length),
          'Content-Range': `bytes ${start}-${end}/${videoSize}`,
        };
        const res = await fetch(init.uploadUrl, {
          method: 'PUT',
          headers,
          body: buf,
        });
        if (!res.ok && res.status !== 201 && res.status !== 206) {
          const text = await res.text();
          throw new TikTokError(
            `chunk upload HTTP ${res.status} (chunk ${i + 1}/${totalChunks}): ${text.slice(0, 300)}`,
            res.status,
            undefined,
            text
          );
        }
        onProgress?.('chunk', { index: i + 1, total: totalChunks, bytes: length });
      }
    } finally {
      await handle.close();
    }
  }

  private async pollStatus(
    publishId: string,
    onProgress: UploadInboxOptions['onProgress'],
    maxAttempts: number,
    intervalMs: number
  ): Promise<string> {
    const url = `${this.cfg.apiBaseUrl}/v2/post/publish/status/fetch/`;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
          'Content-Type': 'application/json; charset=UTF-8',
        },
        body: JSON.stringify({ publish_id: publishId }),
      });
      const text = await res.text();
      if (!res.ok) {
        throw new TikTokError(`status fetch HTTP ${res.status}: ${text.slice(0, 300)}`, res.status, undefined, text);
      }
      let parsed: TikTokPublishStatusResponse;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new TikTokError(`status fetch non-JSON: ${text.slice(0, 300)}`);
      }
      if (parsed.error && parsed.error.code !== 'ok') {
        throw new TikTokError(
          `status fetch error: ${parsed.error.code} ${parsed.error.message}`,
          res.status,
          parsed.error.log_id,
          text
        );
      }
      const status = parsed.data?.status ?? 'UNKNOWN';
      onProgress?.('status', { attempt, status, failReason: parsed.data?.fail_reason });

      // Inbox-mode terminal states: SEND_TO_USER_INBOX (success) or FAILED.
      if (status === 'SEND_TO_USER_INBOX' || status === 'PUBLISH_COMPLETE') {
        return status;
      }
      if (status === 'FAILED') {
        throw new TikTokError(
          `Publish failed: ${parsed.data?.fail_reason ?? 'unknown'}`,
          undefined,
          parsed.error?.log_id
        );
      }
      await sleep(intervalMs);
    }
    throw new TikTokError(`status fetch timed out after ${maxAttempts} attempts (publish_id=${publishId})`);
  }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
