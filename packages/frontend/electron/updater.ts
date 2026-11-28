/**
 * Auto-Updater Module for Electron Main Process
 *
 * - Keeps authoritative updater state so renderer components always sync cleanly
 * - Windows: NSIS auto-download + SHA-512 verified + clean backend stop + pre-update vault snapshot
 * - macOS: assisted DMG download via Electron net.fetch with streaming progress,
 *   SHA-512 verification against latest-mac.yml metadata, clean cancel, and one-click Open / Reveal
 */

import { app, net, shell } from 'electron';
import { autoUpdater, type UpdateInfo as ElectronUpdateInfo } from 'electron-updater';
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync } from 'node:fs';
import { access, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { logger } from './logger';

export type MainUpdaterStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'not-available'
  | 'downloading'
  | 'downloaded'
  | 'error';

export interface MainUpdaterProgress {
  percent: number;
  bytesPerSecond: number;
  transferred: number;
  total: number;
}

export interface MainUpdaterInfo {
  version: string;
  releaseNotes?: string;
  releaseDate?: string;
}

export interface MainUpdaterState {
  status: MainUpdaterStatus;
  updateInfo: MainUpdaterInfo | null;
  progress: MainUpdaterProgress | null;
  error: string | null;
  downloadedFilePath: string | null;
  sha512Verified: boolean;
}

export interface UpdaterDependencies {
  sendToRenderer: (channel: string, data?: unknown) => void;
  triggerPreUpdateSnapshot: () => Promise<void>;
  stopBackendGracefully: () => Promise<void>;
}

const RELEASES_LATEST_URL = 'https://github.com/jobsturm/crm-local/releases/latest';

let deps: UpdaterDependencies | null = null;
let lastRawUpdateInfo: ElectronUpdateInfo | null = null;
let macDownloadController: AbortController | null = null;
let macPartialPath: string | null = null;
let periodicCheckTimer: NodeJS.Timeout | null = null;
let hasAppUpdateConfig = false;

const state: MainUpdaterState = {
  status: 'idle',
  updateInfo: null,
  progress: null,
  error: null,
  downloadedFilePath: null,
  sha512Verified: false,
};

function emit(channel: string, data?: unknown): void {
  deps?.sendToRenderer(channel, data);
}

function normalizeReleaseNotes(notes: ElectronUpdateInfo['releaseNotes']): string | undefined {
  if (!notes) return undefined;
  if (typeof notes === 'string') return notes;
  if (Array.isArray(notes)) {
    return notes.map((n) => (typeof n === 'string' ? n : n.note ?? '')).filter(Boolean).join('\n');
  }
  return undefined;
}

export function getUpdaterState(): MainUpdaterState {
  return { ...state };
}

async function detectAppUpdateConfig(): Promise<boolean> {
  if (process.env.VITE_DEV_SERVER_URL) {
    return false;
  }
  try {
    const updateConfigPath = join(process.resourcesPath, 'app-update.yml');
    await access(updateConfigPath);
    return true;
  } catch {
    return false;
  }
}

export async function setupAutoUpdater(dependencies: UpdaterDependencies): Promise<void> {
  deps = dependencies;

  autoUpdater.logger = {
    info: (msg: unknown) => logger.info(`[autoUpdater] ${String(msg)}`),
    warn: (msg: unknown) => logger.warn(`[autoUpdater] ${String(msg)}`),
    error: (msg: unknown) => logger.error(`[autoUpdater] ${String(msg)}`),
    debug: (msg: unknown) => logger.info(`[autoUpdater:debug] ${String(msg)}`),
  };
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = process.platform !== 'darwin';

  // We ship unsigned builds. Only override Windows signature verification.
  // Integrity is still checked via SHA-512 in latest.yml over HTTPS from GitHub Releases.
  if (process.platform === 'win32') {
    (
      autoUpdater as unknown as {
        verifyUpdateCodeSignature: (publisherName: string[], path: string) => Promise<string | null>;
      }
    ).verifyUpdateCodeSignature = (): Promise<string | null> => Promise.resolve(null);
  }

  const isE2eAuto = process.env.CRM_UPDATER_E2E_AUTO === '1';

  autoUpdater.on('checking-for-update', () => {
    state.status = 'checking';
    state.error = null;
    emit('updater:checking');
  });

  autoUpdater.on('update-available', (info) => {
    lastRawUpdateInfo = info;
    state.status = 'available';
    state.error = null;
    state.updateInfo = {
      version: info.version,
      releaseNotes: normalizeReleaseNotes(info.releaseNotes),
      releaseDate: info.releaseDate,
    };
    emit('updater:available', state.updateInfo);
    if (isE2eAuto) {
      void downloadUpdate();
    }
  });

  autoUpdater.on('update-not-available', () => {
    state.status = 'not-available';
    state.error = null;
    emit('updater:not-available');
  });

  autoUpdater.on('download-progress', (progress) => {
    state.status = 'downloading';
    state.progress = {
      percent: progress.percent,
      bytesPerSecond: progress.bytesPerSecond,
      transferred: progress.transferred,
      total: progress.total,
    };
    emit('updater:progress', state.progress);
  });

  autoUpdater.on('update-downloaded', (info) => {
    state.status = 'downloaded';
    state.progress = null;
    state.sha512Verified = true;
    state.updateInfo = {
      version: info.version,
      releaseNotes: normalizeReleaseNotes(info.releaseNotes),
      releaseDate: info.releaseDate,
    };
    emit('updater:downloaded', {
      version: info.version,
      filePath: state.downloadedFilePath ?? undefined,
      sha512Verified: true,
    });
    if (isE2eAuto) {
      setTimeout(() => {
        void installUpdate(true, false);
      }, 500);
    }
  });

  autoUpdater.on('error', (err) => {
    state.status = 'error';
    state.progress = null;
    state.error = err.message;
    emit('updater:error', { message: err.message });
  });

  hasAppUpdateConfig = await detectAppUpdateConfig();
  if (!hasAppUpdateConfig) {
    logger.info('[autoUpdater] Disabled (no app-update.yml or running in dev mode)');
    return;
  }

  // Initial check after startup (2s in E2E auto mode, 5s normally), then every 6 hours
  setTimeout(() => {
    void checkForUpdates();
  }, isE2eAuto ? 2000 : 5000).unref();

  periodicCheckTimer = setInterval(() => {
    void checkForUpdates();
  }, 6 * 60 * 60 * 1000);
  periodicCheckTimer.unref();
}

export function stopAutoUpdaterTimers(): void {
  if (periodicCheckTimer) {
    clearInterval(periodicCheckTimer);
    periodicCheckTimer = null;
  }
}

export async function checkForUpdates(): Promise<{
  success: boolean;
  updateInfo?: MainUpdaterInfo;
  error?: string;
}> {
  if (!hasAppUpdateConfig) {
    hasAppUpdateConfig = await detectAppUpdateConfig();
  }
  if (!hasAppUpdateConfig) {
    state.status = 'idle';
    state.error = null;
    emit('updater:not-available');
    return {
      success: false,
      error: 'Auto-update configuration is only available in packaged releases.',
    };
  }

  try {
    state.status = 'checking';
    state.error = null;
    const result = await autoUpdater.checkForUpdates();
    if (!result) {
      state.status = 'not-available';
      emit('updater:not-available');
      return { success: true };
    }
    return {
      success: true,
      updateInfo: {
        version: result.updateInfo.version,
        releaseNotes: normalizeReleaseNotes(result.updateInfo.releaseNotes),
        releaseDate: result.updateInfo.releaseDate,
      },
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to check for updates';
    state.status = 'error';
    state.error = message;
    emit('updater:error', { message });
    return { success: false, error: message };
  }
}

function resolveMacDmgAsset(version: string): {
  url: string;
  fileName: string;
  expectedSha512?: string;
} {
  const defaultFileName = `Simpel-CRM-${version}-mac-universal.dmg`;
  const dmgEntry = lastRawUpdateInfo?.files?.find((f) => f.url.endsWith('.dmg'));
  const fileName = dmgEntry?.url ? dmgEntry.url.split('/').pop() ?? defaultFileName : defaultFileName;
  const expectedSha512 = dmgEntry?.sha512;
  const url = `https://github.com/jobsturm/crm-local/releases/download/v${version}/${fileName}`;
  return { url, fileName, expectedSha512 };
}

async function downloadDmgForMac(version: string): Promise<void> {
  if (macDownloadController) {
    return;
  }

  const { url: dmgUrl, fileName, expectedSha512 } = resolveMacDmgAsset(version);
  const downloadsDir = app.getPath('downloads');
  const finalPath = join(downloadsDir, fileName);
  const partialPath = join(downloadsDir, `${fileName}.partial`);
  macPartialPath = partialPath;

  const controller = new AbortController();
  macDownloadController = controller;

  state.status = 'downloading';
  state.error = null;
  state.progress = { percent: 0, bytesPerSecond: 0, transferred: 0, total: 0 };
  emit('updater:progress', state.progress);

  try {
    const response = await net.fetch(dmgUrl, { signal: controller.signal });
    if (!response.ok || !response.body) {
      throw new Error(`HTTP ${response.status} fetching update installer`);
    }

    const totalHeader = response.headers.get('content-length');
    const total = totalHeader ? parseInt(totalHeader, 10) : 0;

    if (existsSync(partialPath)) {
      await unlink(partialPath).catch(() => undefined);
    }

    const hash = createHash('sha512');
    const fileStream = createWriteStream(partialPath);
    const reader = response.body.getReader();

    let transferred = 0;
    let lastEmitTime = Date.now();
    let windowStart = Date.now();
    let windowBytes = 0;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;

        const chunk = Buffer.from(value);
        hash.update(chunk);
        await new Promise<void>((resolveWrite, rejectWrite) => {
          const ok = fileStream.write(chunk, (err) => {
            if (err) rejectWrite(err);
          });
          if (ok) resolveWrite();
          else fileStream.once('drain', resolveWrite);
        });

        transferred += chunk.length;
        windowBytes += chunk.length;

        const now = Date.now();
        if (now - lastEmitTime >= 150) {
          const elapsedSec = Math.max((now - windowStart) / 1000, 0.1);
          const bytesPerSecond = Math.round(windowBytes / elapsedSec);
          const percent = total > 0 ? Math.min(100, (transferred / total) * 100) : 0;
          state.progress = { percent, bytesPerSecond, transferred, total };
          emit('updater:progress', state.progress);
          lastEmitTime = now;
          if (now - windowStart > 2000) {
            windowStart = now;
            windowBytes = 0;
          }
        }
      }

      await new Promise<void>((resolveEnd, rejectEnd) => {
        fileStream.end(() => resolveEnd());
        fileStream.on('error', rejectEnd);
      });
    } catch (err) {
      fileStream.destroy();
      throw err;
    }

    // Verify SHA-512 if latest-mac.yml provided one
    const computedSha512 = hash.digest('base64');
    let sha512Verified = false;
    if (expectedSha512) {
      if (computedSha512 !== expectedSha512) {
        await unlink(partialPath).catch(() => undefined);
        throw new Error('Downloaded update failed SHA-512 integrity verification');
      }
      sha512Verified = true;
    }

    if (existsSync(finalPath)) {
      await unlink(finalPath).catch(() => undefined);
    }
    await rename(partialPath, finalPath);
    macPartialPath = null;

    state.status = 'downloaded';
    state.progress = null;
    state.downloadedFilePath = finalPath;
    state.sha512Verified = sha512Verified;

    emit('updater:downloaded', {
      version,
      filePath: finalPath,
      sha512Verified,
    });
  } catch (err) {
    if (macPartialPath && existsSync(macPartialPath)) {
      await unlink(macPartialPath).catch(() => undefined);
    }
    macPartialPath = null;

    const isAbort =
      controller.signal.aborted || (err instanceof Error && err.name === 'AbortError');
    if (isAbort) {
      state.status = 'available';
      state.progress = null;
      state.error = null;
      emit('updater:available', state.updateInfo);
      return;
    }

    const message = err instanceof Error ? err.message : 'Failed to download update';
    logger.error('[autoUpdater] macOS DMG download failed', err);
    state.status = 'error';
    state.progress = null;
    state.error = message;
    emit('updater:error', { message });

    if (message.includes('HTTP 404') || message.includes('HTTP')) {
      await shell.openExternal(RELEASES_LATEST_URL).catch(() => undefined);
    }
  } finally {
    macDownloadController = null;
  }
}

export async function downloadUpdate(): Promise<{ success: boolean; error?: string }> {
  if (state.status === 'downloading') {
    return { success: true };
  }

  try {
    if (process.platform === 'darwin') {
      const version = state.updateInfo?.version;
      if (!version) {
        return { success: false, error: 'No update version available. Check for updates first.' };
      }
      void downloadDmgForMac(version);
      return { success: true };
    }

    state.status = 'downloading';
    state.error = null;
    state.progress = { percent: 0, bytesPerSecond: 0, transferred: 0, total: 0 };
    emit('updater:progress', state.progress);

    await autoUpdater.downloadUpdate();
    return { success: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to download update';
    state.status = 'error';
    state.progress = null;
    state.error = message;
    emit('updater:error', { message });
    return { success: false, error: message };
  }
}

export async function cancelDownload(): Promise<void> {
  if (macDownloadController) {
    macDownloadController.abort();
    macDownloadController = null;
  }
  if (macPartialPath && existsSync(macPartialPath)) {
    await unlink(macPartialPath).catch(() => undefined);
    macPartialPath = null;
  }
  if (state.status === 'downloading') {
    state.status = state.updateInfo ? 'available' : 'idle';
    state.progress = null;
    state.error = null;
    if (state.updateInfo) {
      emit('updater:available', state.updateInfo);
    }
  }
}

export async function installUpdate(
  isSilent = false,
  isForceRunAfter = true
): Promise<{ success: boolean; error?: string }> {
  if (process.platform === 'darwin') {
    return { success: false, error: 'Use openUpdate or revealUpdate on macOS' };
  }

  try {
    if (deps) {
      await Promise.race([
        deps.triggerPreUpdateSnapshot(),
        new Promise<void>((resolve) => setTimeout(resolve, 10_000)),
      ]).catch(() => undefined);
      await deps.stopBackendGracefully().catch(() => undefined);
    }
    autoUpdater.quitAndInstall(isSilent, isForceRunAfter);
    return { success: true };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Failed to install update',
    };
  }
}

export async function revealDownloadedUpdate(): Promise<{ success: boolean }> {
  if (!state.downloadedFilePath || !existsSync(state.downloadedFilePath)) {
    return { success: false };
  }
  shell.showItemInFolder(state.downloadedFilePath);
  return { success: true };
}

export async function openDownloadedUpdate(): Promise<{ success: boolean; error?: string }> {
  if (!state.downloadedFilePath || !existsSync(state.downloadedFilePath)) {
    return { success: false, error: 'Downloaded installer not found' };
  }
  const errMsg = await shell.openPath(state.downloadedFilePath);
  if (errMsg) {
    return { success: false, error: errMsg };
  }
  return { success: true };
}
