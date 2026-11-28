/**
 * Rotating File Logger for Electron Main Process
 *
 * Writes logs to {userData}/logs/app.log (max 5 MB, keeps 3 rotated files)
 * and mirrors to console.
 */

import { app } from 'electron';
import { join } from 'node:path';
import { appendFileSync, existsSync, mkdirSync, renameSync, statSync, unlinkSync } from 'node:fs';

const MAX_LOG_SIZE_BYTES = 5 * 1024 * 1024;
const MAX_ROTATED_FILES = 3;

let logDirCache: string | null = null;

export function getLogsDir(): string {
  if (!logDirCache) {
    logDirCache = join(app.getPath('userData'), 'logs');
  }
  return logDirCache;
}

function getLogFilePath(): string {
  return join(getLogsDir(), 'app.log');
}

function rotateIfNeeded(filePath: string): void {
  try {
    if (!existsSync(filePath)) return;
    const size = statSync(filePath).size;
    if (size < MAX_LOG_SIZE_BYTES) return;

    const oldest = `${filePath}.${MAX_ROTATED_FILES}`;
    if (existsSync(oldest)) {
      unlinkSync(oldest);
    }
    for (let i = MAX_ROTATED_FILES - 1; i >= 1; i--) {
      const src = `${filePath}.${i}`;
      const dst = `${filePath}.${i + 1}`;
      if (existsSync(src)) {
        renameSync(src, dst);
      }
    }
    renameSync(filePath, `${filePath}.1`);
  } catch {
    // Ignore rotation errors so logging never crashes the app
  }
}

function writeLine(level: 'INFO' | 'WARN' | 'ERROR', message: string): void {
  const line = `${new Date().toISOString()} [${level}] ${message}\n`;
  try {
    const dir = getLogsDir();
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
    }
    const filePath = getLogFilePath();
    rotateIfNeeded(filePath);
    appendFileSync(filePath, line, 'utf-8');
  } catch {
    // Ignore disk log errors
  }
}

export const logger = {
  info(message: string): void {
    console.log(message);
    writeLine('INFO', message);
  },
  warn(message: string): void {
    console.warn(message);
    writeLine('WARN', message);
  },
  error(message: string, err?: unknown): void {
    const detail = err instanceof Error ? `${err.message}\n${err.stack ?? ''}` : err ? String(err) : '';
    const full = detail ? `${message}: ${detail}` : message;
    console.error(full);
    writeLine('ERROR', full);
  },
};
