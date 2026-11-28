/**
 * Electron Main Process
 *
 * Hardened shell lifecycle:
 * - Single-instance lock
 * - Rotating persistent logs
 * - Crash-resilient backend process supervisor with exponential backoff & graceful shutdown
 * - Per-session API auth token & OS Keychain Vault passphrase storage (safeStorage)
 * - Hardened PDF generation & reliable Auto-Updater
 */

import { app, BrowserWindow, ipcMain, dialog, shell, safeStorage } from 'electron';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fork, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { writeFile, unlink } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { logger, getLogsDir } from './logger';
import {
  setupAutoUpdater,
  stopAutoUpdaterTimers,
  checkForUpdates,
  downloadUpdate,
  installUpdate,
  revealDownloadedUpdate,
  openDownloadedUpdate,
  cancelDownload,
  getUpdaterState,
} from './updater';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

app.disableHardwareAcceleration();

// Single-instance enforcement prevents two processes corrupting the same database
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
}

interface PersistedConfig {
  storagePath?: string;
  vaultPath?: string;
  encryptedVaultPassphrase?: string;
}

let mainWindow: BrowserWindow | null = null;
let backendProcess: ChildProcess | null = null;
let backendPort = 3456;
const backendAuthToken = randomBytes(32).toString('hex');
let isQuitting = false;
let backendRestartAttempts = 0;
let lastRestartReset = Date.now();

process.on('uncaughtException', (err) => {
  logger.error('Main process uncaughtException', err);
});

process.on('unhandledRejection', (reason) => {
  logger.error('Main process unhandledRejection', reason);
});

function getConfigPath(): string {
  return join(app.getPath('userData'), 'app-config.json');
}

function readAppConfig(): PersistedConfig {
  const cfgPath = getConfigPath();
  if (!existsSync(cfgPath)) return {};
  try {
    return JSON.parse(readFileSync(cfgPath, 'utf-8')) as PersistedConfig;
  } catch (err) {
    logger.warn(`Failed to parse app-config.json: ${String(err)}`);
    return {};
  }
}

async function writeAppConfigPatch(patch: Partial<PersistedConfig>): Promise<void> {
  const cfgPath = getConfigPath();
  const current = readAppConfig();
  const next = { ...current, ...patch };
  await writeFile(cfgPath, JSON.stringify(next, null, 2), 'utf-8');
}

function getDecryptedVaultPassphrase(): string | undefined {
  const cfg = readAppConfig();
  if (!cfg.encryptedVaultPassphrase) return undefined;
  try {
    if (safeStorage.isEncryptionAvailable()) {
      return safeStorage.decryptString(Buffer.from(cfg.encryptedVaultPassphrase, 'base64'));
    }
  } catch (err) {
    logger.warn(`Could not decrypt cached vault passphrase: ${String(err)}`);
  }
  return undefined;
}

function getBackendPath(): string {
  if (process.env.VITE_DEV_SERVER_URL) {
    // In dev mode __dirname is packages/frontend/dist-electron
    return join(__dirname, '../../backend/dist-bundle/server.cjs');
  }
  return join(process.resourcesPath, 'backend', 'server.cjs');
}

function getStoragePath(): string {
  const cfg = readAppConfig();
  if (cfg.storagePath && cfg.storagePath.trim().length > 0) {
    return cfg.storagePath;
  }
  return join(app.getPath('userData'), 'data');
}

function getDefaultVaultPath(): string {
  const cfg = readAppConfig();
  if (cfg.vaultPath && cfg.vaultPath.trim().length > 0) {
    return cfg.vaultPath;
  }
  return join(homedir(), 'Simpel-CRM-Vault');
}

function sendToRenderer(channel: string, data?: unknown): void {
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
    mainWindow.webContents.send(channel, data);
  }
}

async function startBackend(): Promise<number> {
  return new Promise((resolveStart, rejectStart) => {
    const backendPath = getBackendPath();
    const storagePath = getStoragePath();
    const vaultPath = getDefaultVaultPath();
    const vaultPassphrase = getDecryptedVaultPassphrase();

    logger.info(`Starting backend from: ${backendPath}`);
    logger.info(`Storage path: ${storagePath}`);
    logger.info(`Vault path: ${vaultPath}`);

    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      CRM_STORAGE_PATH: storagePath,
      CRM_VAULT_PATH: vaultPath,
      CRM_CONFIG_PATH: getConfigPath(),
      CRM_AUTH_TOKEN: backendAuthToken,
      CRM_APP_VERSION: app.getVersion(),
      PORT: String(backendPort),
    };
    if (vaultPassphrase) {
      childEnv.CRM_VAULT_PASSPHRASE = vaultPassphrase;
    }

    const child = fork(backendPath, [], {
      env: childEnv,
      stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
    });
    backendProcess = child;

    let settled = false;
    let stdoutBuffer = '';

    const startupTimeout = setTimeout(() => {
      if (!settled) {
        settled = true;
        rejectStart(new Error('Backend startup timeout (15s)'));
      }
    }, 15_000);

    child.stdout?.on('data', (data: Buffer) => {
      stdoutBuffer += data.toString();
      const lines = stdoutBuffer.split(/\r?\n/);
      stdoutBuffer = lines.pop() ?? '';

      for (const line of lines) {
        if (!line.trim()) continue;
        logger.info(`[Backend] ${line}`);
        if (line.includes('CRM Backend running') && !settled) {
          settled = true;
          clearTimeout(startupTimeout);
          const portMatch = line.match(/(?:localhost|127\.0\.0\.1):(\d+)/);
          if (portMatch?.[1]) {
            backendPort = parseInt(portMatch[1], 10);
          }
          backendRestartAttempts = 0;
          resolveStart(backendPort);
        }
      }
    });

    child.stderr?.on('data', (data: Buffer) => {
      logger.error(`[Backend Error] ${data.toString().trim()}`);
    });

    child.on('error', (err) => {
      logger.error('Failed to spawn backend', err);
      if (!settled) {
        settled = true;
        clearTimeout(startupTimeout);
        rejectStart(err);
      }
    });

    child.on('exit', (code, signal) => {
      logger.warn(`Backend process exited (code=${code}, signal=${signal})`);
      if (backendProcess === child) {
        backendProcess = null;
      }
      if (!settled) {
        settled = true;
        clearTimeout(startupTimeout);
        rejectStart(new Error(`Backend exited prematurely with code ${code}`));
        return;
      }

      if (!isQuitting) {
        void handleUnexpectedBackendExit();
      }
    });
  });
}

async function handleUnexpectedBackendExit(): Promise<void> {
  const now = Date.now();
  if (now - lastRestartReset > 60_000) {
    backendRestartAttempts = 0;
    lastRestartReset = now;
  }

  if (backendRestartAttempts >= 5) {
    logger.error('Backend crashed too many times in 60s; giving up');
    sendToRenderer('backend:failed', {
      message: 'Backend process stopped unexpectedly. Please restart Simpel CRM.',
    });
    return;
  }

  backendRestartAttempts++;
  const delayMs = Math.min(500 * 2 ** (backendRestartAttempts - 1), 8000);
  logger.warn(`Restarting backend in ${delayMs}ms (attempt ${backendRestartAttempts}/5)...`);
  sendToRenderer('backend:restarting', { attempt: backendRestartAttempts });

  await new Promise((r) => setTimeout(r, delayMs));
  if (isQuitting) return;

  try {
    backendPort = await startBackend();
    sendToRenderer('backend:ready', { port: backendPort });
  } catch (err) {
    logger.error('Backend restart attempt failed', err);
    void handleUnexpectedBackendExit();
  }
}

async function stopBackendGracefully(): Promise<void> {
  const child = backendProcess;
  if (!child) return;
  backendProcess = null;

  logger.info('Stopping backend gracefully...');
  await new Promise<void>((resolveStop) => {
    let finished = false;
    const finish = (): void => {
      if (finished) return;
      finished = true;
      resolveStop();
    };

    child.once('exit', finish);
    try {
      child.kill('SIGTERM');
    } catch {
      finish();
      return;
    }

    setTimeout(() => {
      if (!finished) {
        logger.warn('Backend did not exit on SIGTERM within 5s, sending SIGKILL');
        try {
          child.kill('SIGKILL');
        } catch {
          // Ignore
        }
        finish();
      }
    }, 5000).unref();
  });
}

async function triggerPreUpdateSnapshot(): Promise<void> {
  try {
    await fetch(`http://127.0.0.1:${backendPort}/api/vault/snapshot`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CRM-Token': backendAuthToken,
      },
      body: JSON.stringify({ reason: 'pre-update' }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (err) {
    logger.warn(`Pre-update snapshot failed or timed out: ${String(err)}`);
  }
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    title: `Simpel CRM v${app.getVersion()}`,
    width: 1400,
    height: 900,
    minWidth: 1024,
    minHeight: 768,
    webPreferences: {
      preload: join(__dirname, 'preload.mjs'),
      nodeIntegration: false,
      contextIsolation: true,
    },
    show: false,
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    logger.error(`Renderer process gone: reason=${details.reason}, exitCode=${details.exitCode}`);
    if (details.reason !== 'clean-exit' && mainWindow && !mainWindow.isDestroyed()) {
      void dialog
        .showMessageBox(mainWindow, {
          type: 'error',
          title: 'Window Crashed',
          message: 'The application window encountered an unexpected error.',
          buttons: ['Reload', 'Quit'],
          defaultId: 0,
        })
        .then(({ response }) => {
          if (response === 0) {
            mainWindow?.reload();
          } else {
            app.quit();
          }
        });
    }
  });

  if (process.env.VITE_DEV_SERVER_URL) {
    void mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
    mainWindow.webContents.openDevTools();
  } else {
    void mainWindow.loadFile(join(__dirname, '../dist/index.html'));
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

app.whenReady().then(async () => {
  if (!gotSingleInstanceLock) return;

  try {
    if (!process.env.VITE_DEV_SERVER_URL || process.env.BUNDLE_BACKEND === 'true') {
      logger.info('Starting bundled backend...');
      backendPort = await startBackend();
      logger.info(`Backend started on port ${backendPort}`);
    }

    createWindow();
    await setupAutoUpdater({
      sendToRenderer,
      triggerPreUpdateSnapshot,
      stopBackendGracefully,
    });

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
      }
    });
  } catch (error) {
    logger.error('Failed to start app', error);
    dialog.showErrorBox('Startup Error', `Failed to start backend: ${error}`);
    app.quit();
  }
});

app.on('window-all-closed', () => {
  app.quit();
});

app.on('before-quit', (event) => {
  if (isQuitting) return;
  isQuitting = true;
  stopAutoUpdaterTimers();

  if (backendProcess) {
    event.preventDefault();
    void stopBackendGracefully().finally(() => {
      app.quit();
    });
  }
});

// ============================================================
// IPC Handlers
// ============================================================

ipcMain.handle(
  'dialog:saveFile',
  async (
    _event,
    options: {
      title: string;
      defaultPath: string;
      filters: Array<{ name: string; extensions: string[] }>;
    }
  ) => {
    const result = await dialog.showSaveDialog({
      title: options.title,
      defaultPath: options.defaultPath,
      filters: options.filters,
    });
    return {
      canceled: result.canceled,
      filePath: result.filePath,
    };
  }
);

ipcMain.handle(
  'dialog:selectDirectory',
  async (
    _event,
    options?: {
      title?: string;
      defaultPath?: string;
    }
  ) => {
    const result = await dialog.showOpenDialog({
      properties: ['openDirectory', 'createDirectory'],
      title: options?.title ?? 'Select Directory',
      defaultPath: options?.defaultPath,
    });
    return {
      canceled: result.canceled,
      filePath: result.filePaths[0],
    };
  }
);

ipcMain.handle(
  'pdf:generate',
  async (_event, html: string, filePath: string): Promise<{ success: boolean; error?: string }> => {
    const tempHtmlPath = join(tmpdir(), `crm-pdf-${randomUUID()}.html`);
    let pdfWindow: BrowserWindow | null = null;

    try {
      await writeFile(tempHtmlPath, html, 'utf-8');

      pdfWindow = new BrowserWindow({
        show: false,
        webPreferences: {
          nodeIntegration: false,
          contextIsolation: true,
        },
      });

      await pdfWindow.loadFile(tempHtmlPath);
      await pdfWindow.webContents.executeJavaScript('document.fonts.ready');
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 200));

      const pdfData = await pdfWindow.webContents.printToPDF({
        printBackground: true,
        pageSize: 'A4',
        margins: { top: 0, bottom: 0, left: 0, right: 0 },
      });

      await writeFile(filePath, pdfData);
      return { success: true };
    } catch (error) {
      logger.error('PDF generation failed', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error generating PDF',
      };
    } finally {
      if (pdfWindow && !pdfWindow.isDestroyed()) {
        pdfWindow.destroy();
      }
      await unlink(tempHtmlPath).catch(() => undefined);
    }
  }
);

ipcMain.handle(
  'file:saveText',
  async (_event, content: string, filePath: string): Promise<{ success: boolean; error?: string }> => {
    try {
      await writeFile(filePath, content, 'utf-8');
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error saving file',
      };
    }
  }
);

ipcMain.handle('shell:openFolder', async (_event, targetPath: string): Promise<{ success: boolean; error?: string }> => {
  try {
    if (typeof targetPath !== 'string' || !targetPath) {
      return { success: false, error: 'Invalid path' };
    }
    const resolved = resolve(targetPath);
    if (!existsSync(resolved) || !statSync(resolved).isDirectory()) {
      return { success: false, error: 'Directory does not exist' };
    }
    const err = await shell.openPath(resolved);
    return err ? { success: false, error: err } : { success: true };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : 'Failed to open folder' };
  }
});

ipcMain.handle('logs:openFolder', async (): Promise<{ success: boolean; error?: string }> => {
  const dir = getLogsDir();
  if (!existsSync(dir)) {
    return { success: false, error: 'No logs directory yet' };
  }
  const err = await shell.openPath(dir);
  return err ? { success: false, error: err } : { success: true };
});

// Vault passphrase persistence via OS Keychain (safeStorage)
ipcMain.handle('vault:savePassphrase', async (_event, passphrase: string): Promise<{ success: boolean }> => {
  try {
    if (safeStorage.isEncryptionAvailable() && passphrase) {
      const encrypted = safeStorage.encryptString(passphrase).toString('base64');
      await writeAppConfigPatch({ encryptedVaultPassphrase: encrypted });
      return { success: true };
    }
    return { success: false };
  } catch {
    return { success: false };
  }
});

ipcMain.handle('vault:clearPassphrase', async (): Promise<{ success: boolean }> => {
  try {
    await writeAppConfigPatch({ encryptedVaultPassphrase: undefined });
    return { success: true };
  } catch {
    return { success: false };
  }
});

// Auto-Updater IPC Handlers
ipcMain.handle('updater:check', () => checkForUpdates());
ipcMain.handle('updater:download', () => downloadUpdate());
ipcMain.handle('updater:install', () => installUpdate());
ipcMain.handle('updater:reveal', () => revealDownloadedUpdate());
ipcMain.handle('updater:open', () => openDownloadedUpdate());
ipcMain.handle('updater:cancel-download', () => cancelDownload());
ipcMain.handle('updater:get-state', () => getUpdaterState());

// App & Backend IPC Handlers
ipcMain.handle('app:version', () => app.getVersion());
ipcMain.handle('backend:port', () => backendPort);
ipcMain.handle('backend:authToken', () => backendAuthToken);
ipcMain.handle('storage:path', () => getStoragePath());
