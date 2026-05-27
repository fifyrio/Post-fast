# Post-fast

Upload local videos to **TikTok user inbox (drafts)** via the official Content Posting API. Multi-account ready.

After upload, the video appears in the user's TikTok mobile app under **Inbox → Drafts**, where the user finalizes captions / hashtags / privacy and publishes.

> Inbox/draft mode does **not** require the Content Posting API audit that direct publishing does. You only need a registered TikTok Developer app with the Content Posting API product enabled and the `video.upload` scope.

---

## Features

- OAuth 2.0 with **PKCE (S256)** + CSRF `state` check
- Automatic **refresh-token** rotation (60 s buffer)
- **Chunked upload** (5 MB – 64 MB chunks, 10 MB default)
- Status polling until `SEND_TO_USER_INBOX`
- **Multi-account** token store — JSON files, `chmod 600`
- Pluggable store interface — swap for SQLite / Postgres later without changing callers

---

## Prerequisites

1. A TikTok Developer app at <https://developers.tiktok.com>
2. Product added: **Content Posting API**
3. Scope enabled: `video.upload`
4. Redirect URI registered (exactly, including port): `http://localhost:5174/callback`
5. Node 18+ and `pnpm`

---

## Install

```bash
pnpm install
cp .env.example .env
# fill in TIKTOK_CLIENT_KEY and TIKTOK_CLIENT_SECRET
```

---

## Usage

### 1. Login (one-shot, per account)

```bash
pnpm tiktok:login
```

This prints an authorize URL and starts a local callback server. Open the URL in your browser, authorize the app, and the script will capture the code, exchange it for tokens, and save them under `$TIKTOK_TOKEN_DIR/<open_id>.json`.

The first account to log in becomes the **default**. Re-run `tiktok:login` to add more accounts.

### 2. Upload a video to draft

```bash
# Uses the default account
pnpm tiktok:upload --file path/to/video.mp4

# Pick a specific account by open_id
pnpm tiktok:upload --file path/to/video.mp4 --account <open_id>
```

The script:
1. Refreshes the access token if needed
2. Calls `/v2/post/publish/inbox/video/init/` for an upload URL + `publish_id`
3. PUTs the file in chunks
4. Polls `/v2/post/publish/status/fetch/` until status is `SEND_TO_USER_INBOX`

After success, open the TikTok app → Inbox notifications → **Drafts** to finalize and publish.

---

## Project Layout

```
src/
├── config.ts                # env loader
└── tiktok/
    ├── types.ts             # shared types + TikTokError
    ├── token-store.ts       # file-backed multi-account store
    ├── auth.ts              # OAuth PKCE flow + token refresh
    └── upload-inbox.ts      # chunked upload + status polling
scripts/
├── tiktok-login.ts          # interactive OAuth login
└── run-tiktok-upload.ts     # upload CLI
```

---

## Environment Variables

| Variable | Required | Default |
|----------|----------|---------|
| `TIKTOK_CLIENT_KEY` | yes | — |
| `TIKTOK_CLIENT_SECRET` | yes | — |
| `TIKTOK_REDIRECT_URI` | no | `http://localhost:5174/callback` |
| `TIKTOK_SCOPES` | no | `user.info.basic,video.upload` |
| `TIKTOK_TOKEN_DIR` | no | `$HOME/.tiktok-tokens` |

---

## TikTok Video Spec Limits

Per the TikTok Content Posting API documentation:

- Max size: 4 GB
- Max duration: 10 min
- Formats: MP4, MOV, WebM
- Aspect ratio: any (9:16 recommended)

This tool does **not** validate spec locally — if your video violates limits, the status endpoint returns `FAILED` with `fail_reason`.

---

## Multi-Account Notes

- Token files: `$TIKTOK_TOKEN_DIR/<open_id>.json` (mode `600`)
- A pointer file `default.json` tracks the default account
- Switch default by inspecting `list()` output then writing the chosen record to `default.json` (currently a manual step; CLI flag can be added)
- Store interface (`TikTokTokenStore`) is intentionally minimal so a SQLite / Postgres backend can replace it without touching `auth.ts` or `upload-inbox.ts`

---

## Security

- `.env` and `.tiktok-tokens/` are in `.gitignore`
- Token files written with `chmod 600`
- Access + refresh tokens never logged
- PKCE protects against authorization-code interception
- `state` parameter validated on callback for CSRF protection

---

## Troubleshooting

| Symptom | Likely cause |
|---------|--------------|
| `OAuth error: invalid_scope` | App is missing the `video.upload` scope in TikTok developer portal |
| `Token exchange HTTP 400 ... redirect_uri_mismatch` | Registered redirect URI does not match `TIKTOK_REDIRECT_URI` exactly |
| `inbox init error: ... rate_limit_exceeded` | Hit TikTok per-user / per-app rate limit; back off |
| `Publish failed: video_pull_failed_corrupted_file` | Video is malformed; re-encode and retry |
| `TikTok refresh token expired` | Re-run `pnpm tiktok:login` for that account |

---

## References

- [TikTok Content Posting API — Upload Video](https://developers.tiktok.com/doc/content-posting-api-reference-upload-video)
- [TikTok OAuth 2.0](https://developers.tiktok.com/doc/login-kit-web)

---

## License

MIT
