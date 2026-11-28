import { Router, Request, Response, NextFunction } from 'express';
import type { StorageService } from '../services/storage.service.js';
import { BackupService } from '../services/backup.service.js';
import type { BackupInfoDto, BackupResultDto, ValidatePathResultDto } from '@crm-local/shared';

export function createBackupRoutes(storage: StorageService, backup: BackupService): Router {
  const router = Router();

  router.post(
    '/',
    async (_req: Request, res: Response<BackupResultDto>, next: NextFunction): Promise<void> => {
      try {
        const result = await backup.runBackup(true, 'manual');
        if (result.error === 'in-progress') {
          res.status(409).json({ success: false, error: 'Backup already in progress' });
          return;
        }
        if (!result.success) {
          res.status(500).json({ success: false, error: result.error ?? 'Backup failed' });
          return;
        }
        res.json({
          success: true,
          path: result.path,
          timestamp: result.timestamp,
        });
      } catch (error) {
        next(error);
      }
    }
  );

  router.get(
    '/',
    async (_req: Request, res: Response<BackupInfoDto>, next: NextFunction): Promise<void> => {
      try {
        const [backups, lastBackupTimestamp] = await Promise.all([
          backup.listBackups(),
          backup.getLastBackupTimestamp(),
        ]);
        res.json({
          backups,
          lastBackupTimestamp,
          backupPath: backup.getBackupPath(),
        });
      } catch (error) {
        next(error);
      }
    }
  );

  router.post(
    '/validate-path',
    async (
      req: Request<object, ValidatePathResultDto, { path?: unknown }>,
      res: Response<ValidatePathResultDto>,
      next: NextFunction
    ): Promise<void> => {
      try {
        const body = req.body as { path?: unknown } | undefined;
        const rawPath = body?.path;
        if (typeof rawPath !== 'string' || rawPath.trim().length === 0) {
          res.status(400).json({ ok: false, error: 'invalid-path' });
          return;
        }
        const result = await BackupService.validateCustomPath(rawPath, storage.getStoragePath());
        res.json(result);
      } catch (error) {
        next(error);
      }
    }
  );

  return router;
}
