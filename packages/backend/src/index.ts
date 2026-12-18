/**
 * CRM Local Backend Server
 *
 * Unified Express application factory and standalone entry point.
 */

import express, { type Express, type Request, type Response, type NextFunction } from 'express';
import cors from 'cors';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRoutes } from './routes/index.js';
import { errorHandler } from './middleware/error-handler.js';
import { StorageService } from './services/storage.service.js';
import { BackupService, type BackupServiceOptions } from './services/backup.service.js';
import { McpService } from './services/mcp.service.js';

export interface CreateAppOptions extends BackupServiceOptions {
  authToken?: string;
}

export type AppWithServices = Express & {
  storageService: StorageService;
  backupService: BackupService;
  mcpService: McpService;
};

function isAllowedCorsOrigin(origin: string | undefined): boolean {
  if (!origin || origin === 'null') return true;
  if (origin.startsWith('file://')) return true;
  return /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
}

export function createApp(storagePath: string, options: CreateAppOptions = {}): AppWithServices {
  const app = express() as AppWithServices;

  app.use(
    cors({
      origin: (origin, callback) => {
        if (isAllowedCorsOrigin(origin)) {
          callback(null, true);
        } else {
          callback(new Error('Not allowed by CORS'));
        }
      },
    })
  );

  app.use(express.json({ limit: '5mb' }));

  const authToken = options.authToken ?? process.env.CRM_AUTH_TOKEN;
  if (authToken) {
    app.use('/api', (req: Request, res: Response, next: NextFunction): void => {
      if (req.header('X-CRM-Token') !== authToken) {
        res.status(401).json({
          statusCode: 401,
          message: 'Unauthorized',
          error: 'Unauthorized',
        });
        return;
      }
      next();
    });
  }

  const storageService = new StorageService(storagePath);
  const backupService = new BackupService(storageService, {
    defaultVaultPath: options.defaultVaultPath,
    appVersion: options.appVersion,
  });
  const mcpService = new McpService(storageService, {
    appVersion: options.appVersion,
  });

  app.use('/api', createRoutes(storageService, backupService, mcpService));

  app.get('/health', (_req: Request, res: Response): void => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
  });

  // JSON 404 for unknown API endpoints
  app.use('/api', (_req: Request, res: Response): void => {
    res.status(404).json({
      statusCode: 404,
      message: 'Endpoint not found',
      error: 'NotFound',
    });
  });

  app.use(errorHandler);

  app.storageService = storageService;
  app.backupService = backupService;
  app.mcpService = mcpService;

  return app;
}

export async function initializeServices(app: AppWithServices): Promise<void> {
  await app.storageService.initialize({
    onBeforeMigration: async () => {
      await app.backupService.runBackup(true, 'pre-migration').catch(() => undefined);
    },
    onCorruptDatabase: async () => {
      return app.backupService.recoverCorruptDatabase();
    },
  });
  app.backupService.start();
  await app.mcpService.syncWithSettings();
}

/**
 * Start the server (only runs when this file is the entry point)
 */
async function start(): Promise<void> {
  const port = process.env.PORT ? parseInt(process.env.PORT, 10) : 3456;
  const storagePath = process.env.CRM_STORAGE_PATH ?? process.env.STORAGE_PATH ?? './data';

  const app = createApp(storagePath);

  try {
    await initializeServices(app);

    const server = app.listen(port, '127.0.0.1', () => {
      console.log(`🚀 CRM Backend running on http://127.0.0.1:${port}`);
      console.log(`📁 Storage path: ${storagePath}`);
    });

    const shutdown = async (): Promise<void> => {
      await app.mcpService.stop();
      app.backupService.stop();
      await app.backupService.waitForIdle(15_000);
      server.close(() => process.exit(0));
      server.closeIdleConnections();
    };

    process.on('SIGINT', () => void shutdown());
    process.on('SIGTERM', () => void shutdown());
  } catch (error) {
    console.error('Failed to start server:', error);
    process.exit(1);
  }
}

const isMainModule =
  typeof import.meta !== 'undefined' &&
  typeof import.meta.url === 'string' &&
  import.meta.url.startsWith('file://') &&
  Boolean(process.argv[1]) &&
  fileURLToPath(import.meta.url) === resolve(process.argv[1] as string);
if (isMainModule) {
  void start();
}
