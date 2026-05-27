/**
 * TikTok Content Posting API types.
 * Reference: https://developers.tiktok.com/doc/content-posting-api-reference-upload-video
 */

export interface TikTokTokenRecord {
  openId: string;
  accessToken: string;
  refreshToken: string;
  scope: string;
  /** Unix epoch ms when access_token expires. */
  expiresAt: number;
  /** Unix epoch ms when refresh_token expires. */
  refreshExpiresAt: number;
  tokenType: string;
  /** ISO timestamp of last save — used for audit. */
  savedAt: string;
}

export interface TikTokAuthTokenResponse {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  refresh_expires_in: number;
  open_id: string;
  scope: string;
  token_type: string;
}

export interface TikTokInboxInitResponse {
  data: {
    publish_id: string;
    upload_url: string;
  };
  error: {
    code: string;
    message: string;
    log_id: string;
  };
}

export interface TikTokPublishStatusResponse {
  data: {
    status:
      | 'PROCESSING_UPLOAD'
      | 'SEND_TO_USER_INBOX'
      | 'PROCESSING_DOWNLOAD'
      | 'PUBLISH_COMPLETE'
      | 'FAILED'
      | string;
    fail_reason?: string;
    publicly_available_post_id?: string[];
    uploaded_bytes?: number;
  };
  error: {
    code: string;
    message: string;
    log_id: string;
  };
}

export interface ChunkPlan {
  /** Bytes per chunk (last may be smaller). */
  chunkSize: number;
  totalChunks: number;
  videoSize: number;
}

export class TikTokError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
    public readonly logId?: string,
    public readonly responseBody?: string
  ) {
    super(message);
    this.name = 'TikTokError';
  }
}
