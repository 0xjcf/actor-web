import { randomUUID } from 'node:crypto';
import { linkSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export type DurableRecord = {
  read(): unknown | null;
  write(value: unknown): void;
  create(value: unknown): boolean;
};

function isErrno(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code;
}

/**
 * Local filesystem fixture. Publish a complete record with rename.
 * First claims use link and do not replace an existing file.
 */
export function durableRecord(directory: string, name: string): DurableRecord {
  if (name.includes('/') || name.includes('\\') || name.includes('..')) {
    throw new Error('Invalid record name');
  }
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, name);
  return {
    read() {
      try {
        return JSON.parse(readFileSync(path, 'utf8')) as unknown;
      } catch (error) {
        if (isErrno(error, 'ENOENT')) return null;
        throw error;
      }
    },
    write(value) {
      const tmp = join(directory, `.${randomUUID()}.tmp`);
      writeFileSync(tmp, JSON.stringify(value), { flag: 'wx', mode: 0o600 });
      renameSync(tmp, path);
    },
    create(value) {
      const tmp = join(directory, `.${randomUUID()}.tmp`);
      writeFileSync(tmp, JSON.stringify(value), { flag: 'wx', mode: 0o600 });
      try {
        linkSync(tmp, path);
        return true;
      } catch (error) {
        if (isErrno(error, 'EEXIST')) return false;
        throw error;
      } finally {
        unlinkSync(tmp);
      }
    },
  };
}
