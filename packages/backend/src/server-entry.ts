/**
 * Backend Server Entry Point for Electron Bundling
 *
 * Reuses createApp / initializeServices from index.ts so standalone and bundled
 * servers stay identical.
 */

import type { Server } from 'node:http';
import { createApp, initializeServices, type AppWithServices } from './index.js';
import { readPersistedAppConfig } from './utils/app-config.js';

let server: Server | null = null;
let activeApp: AppWithServices | null = null;
let activePort: number | null = null;
let activeStoragePath: string | null = null;
let isShuttingDown = false;

export interface StartServerOptions {
  port?: number;
  storagePath: string;
}

export interface ServerInfo {
  port: number;
  storagePath: string;
}

/**
 * Start the backend server
 */
export async function startServer(options: StartServerOptions): Promise<ServerInfo> {
  const { port = 3456 } = options;

  if (server && activePort !== null && activeStoragePath !== null) {
    console.log('Server already running');
    return { port: activePort, storagePath: activeStoragePath };
  }

  // Prefer persisted storage path from app config if available
  const persisted = await readPersistedAppConfig();
  const storagePath = persisted.storagePath ?? options.storagePath;

  const app = createApp(storagePath);
  activeApp = app;
  activeStoragePath = storagePath;

  // Bind HTTP port first, then initialize storage & Vault
  const tryListen = (tryPort: number, maxRetries: number): Promise<ServerInfo> => {
    return new Promise((resolve, reject) => {
      const candidate = app.listen(tryPort, '127.0.0.1');

      const onError = (err: NodeJS.ErrnoException): void => {
        if (err.code === 'EADDRINUSE' && maxRetries > 0) {
          console.log(`Port ${tryPort} is in use, trying ${tryPort + 1}...`);
          candidate.close();
          tryListen(tryPort + 1, maxRetries - 1).then(resolve).catch(reject);
        } else {
          reject(err);
        }
      };

      candidate.once('error', onError);
      candidate.once('listening', () => {
        candidate.removeListener('error', onError);
        server = candidate;
        activePort = tryPort;
        console.log(`🚀 CRM Backend running on http://127.0.0.1:${tryPort}`);
        console.log(`📁 Storage path: ${storagePath}`);
        resolve({ port: tryPort, storagePath });
      });
    });
  };

  await initializeServices(app);
  try {
    return await tryListen(port, 10);
  } catch (err) {
    await app.mcpService.stop();
    app.backupService.stop();
    throw err;
  }
}

/**
 * Stop the backend server gracefully (waits for active backup snapshot)
 */
export async function stopServer(): Promise<void> {
  if (isShuttingDown) return;
  isShuttingDown = true;

  try {
    await activeApp?.mcpService.stop();
    activeApp?.backupService.stop();
    await activeApp?.backupService.waitForIdle(15_000);

    await new Promise<void>((resolve) => {
      if (server) {
        server.close(() => {
          console.log('🛑 CRM Backend stopped');
          server = null;
          activePort = null;
          activeApp = null;
          resolve();
        });
        server.closeIdleConnections();
        setTimeout(() => {
          server?.closeAllConnections();
          resolve();
        }, 3000).unref();
      } else {
        activeApp = null;
        resolve();
      }
    });
  } finally {
    isShuttingDown = false;
  }
}

// Auto-start when run directly (works with both ESM and CJS bundled formats)
const isMainModule =
  typeof require !== 'undefined' &&
  typeof module !== 'undefined' &&
  (require.main === module || Boolean(process.argv[1]?.endsWith('server.cjs')));

if (isMainModule) {
  const storagePath = process.env.CRM_STORAGE_PATH || './data';
  const port = process.env.PORT ? parseInt(process.env.PORT, 10) : 3456;

  process.on('uncaughtException', (err) => {
    console.error('[Backend] Uncaught exception:', err);
  });
  process.on('unhandledRejection', (reason) => {
    console.error('[Backend] Unhandled rejection:', reason);
  });
  process.on('SIGINT', () => {
    void stopServer().then(() => process.exit(0));
  });
  process.on('SIGTERM', () => {
    void stopServer().then(() => process.exit(0));
  });

  startServer({ storagePath, port }).catch((err: unknown) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}
