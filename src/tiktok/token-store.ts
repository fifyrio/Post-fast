import { mkdir, readFile, writeFile, readdir, unlink, chmod } from 'node:fs/promises';
import path from 'node:path';
import type { TikTokTokenRecord } from './types.ts';

/**
 * File-backed multi-account TikTok token store.
 *
 * Layout: <tokenDir>/<openId>.json
 *   <tokenDir>/default.json — symlink-equivalent: copy of the default account.
 *
 * Designed as a drop-in: swap implementation for SQLite / Postgres later
 * by keeping the same interface (get/list/save/delete/getDefault/setDefault).
 *
 * NOTE: files are chmod 600 because they contain access + refresh tokens.
 */
export class TikTokTokenStore {
  constructor(private readonly tokenDir: string) {}

  private async ensureDir(): Promise<void> {
    await mkdir(this.tokenDir, { recursive: true, mode: 0o700 });
  }

  private fileFor(openId: string): string {
    if (!/^[A-Za-z0-9_.-]+$/.test(openId)) {
      throw new Error(`Invalid openId for filename: ${openId}`);
    }
    return path.join(this.tokenDir, `${openId}.json`);
  }

  async save(record: TikTokTokenRecord): Promise<void> {
    await this.ensureDir();
    const filePath = this.fileFor(record.openId);
    await writeFile(filePath, JSON.stringify(record, null, 2), { encoding: 'utf-8' });
    await chmod(filePath, 0o600);

    // If no default exists yet, set this account as default.
    const defaultPath = path.join(this.tokenDir, 'default.json');
    try {
      await readFile(defaultPath, 'utf-8');
    } catch {
      await writeFile(defaultPath, JSON.stringify(record, null, 2), { encoding: 'utf-8' });
      await chmod(defaultPath, 0o600);
    }
  }

  async get(openId: string): Promise<TikTokTokenRecord | null> {
    try {
      const raw = await readFile(this.fileFor(openId), 'utf-8');
      return JSON.parse(raw) as TikTokTokenRecord;
    } catch (err: unknown) {
      if (isFsNotFound(err)) return null;
      throw err;
    }
  }

  async getDefault(): Promise<TikTokTokenRecord | null> {
    try {
      const raw = await readFile(path.join(this.tokenDir, 'default.json'), 'utf-8');
      return JSON.parse(raw) as TikTokTokenRecord;
    } catch (err: unknown) {
      if (isFsNotFound(err)) return null;
      throw err;
    }
  }

  async setDefault(openId: string): Promise<void> {
    const record = await this.get(openId);
    if (!record) throw new Error(`No token record for openId=${openId}`);
    const defaultPath = path.join(this.tokenDir, 'default.json');
    await writeFile(defaultPath, JSON.stringify(record, null, 2), { encoding: 'utf-8' });
    await chmod(defaultPath, 0o600);
  }

  async list(): Promise<TikTokTokenRecord[]> {
    try {
      const files = await readdir(this.tokenDir);
      const results: TikTokTokenRecord[] = [];
      for (const f of files) {
        if (!f.endsWith('.json') || f === 'default.json') continue;
        try {
          const raw = await readFile(path.join(this.tokenDir, f), 'utf-8');
          results.push(JSON.parse(raw) as TikTokTokenRecord);
        } catch {
          // Skip malformed files silently — they're never partially written by save().
        }
      }
      return results;
    } catch (err: unknown) {
      if (isFsNotFound(err)) return [];
      throw err;
    }
  }

  async delete(openId: string): Promise<void> {
    try {
      await unlink(this.fileFor(openId));
    } catch (err: unknown) {
      if (!isFsNotFound(err)) throw err;
    }
  }
}

function isFsNotFound(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code: string }).code === 'ENOENT'
  );
}
