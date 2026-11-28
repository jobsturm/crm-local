/**
 * Data Vault API Routes
 */

import { Router, Request, Response, NextFunction } from 'express';
import type { StorageService } from '../services/storage.service.js';
import { BackupService } from '../services/backup.service.js';
import type {
  VaultStatusDto,
  VaultRunResultDto,
  VaultVerifyResultDto,
  VaultRestoreResultDto,
  VaultSnapshotReason,
  ValidatePathResultDto,
} from '@crm-local/shared';
import { badRequest } from '../middleware/error-handler.js';

const VALID_REASONS = new Set<VaultSnapshotReason>([
  'scheduled',
  'manual',
  'pre-reset',
  'pre-migration',
  'pre-restore',
  'pre-update',
]);

export function createVaultRoutes(storage: StorageService, backup: BackupService): Router {
  const router = Router();

  router.get(
    '/status',
    async (_req: Request, res: Response<VaultStatusDto>, next: NextFunction): Promise<void> => {
      try {
        const status = await backup.getStatus();
        res.json(status);
      } catch (error) {
        next(error);
      }
    }
  );

  router.post(
    '/dismiss-recovery-notice',
    (_req: Request, res: Response<{ success: boolean }>): void => {
      storage.clearRecoveryNotice();
      res.json({ success: true });
    }
  );

  router.post(
    '/snapshot',
    async (
      req: Request<object, VaultRunResultDto, { reason?: unknown }>,
      res: Response<VaultRunResultDto>,
      next: NextFunction
    ): Promise<void> => {
      try {
        const body = req.body as { reason?: unknown } | undefined;
        const rawReason = body?.reason;
        const reason: VaultSnapshotReason =
          typeof rawReason === 'string' && VALID_REASONS.has(rawReason as VaultSnapshotReason)
            ? (rawReason as VaultSnapshotReason)
            : 'manual';

        const result = await backup.runBackup(true, reason);
        if (result.error === 'in-progress') {
          res.status(409).json(result);
          return;
        }
        if (!result.success) {
          res.status(result.error === 'vault-locked' ? 423 : 500).json(result);
          return;
        }
        res.json(result);
      } catch (error) {
        next(error);
      }
    }
  );

  router.post(
    '/verify',
    async (
      req: Request<object, { results: VaultVerifyResultDto[] }, { snapshotId?: unknown }>,
      res: Response<{ results: VaultVerifyResultDto[] }>,
      next: NextFunction
    ): Promise<void> => {
      try {
        const body = req.body as { snapshotId?: unknown } | undefined;
        const snapshotId = body?.snapshotId;
        if (snapshotId !== undefined) {
          if (typeof snapshotId !== 'string' || !snapshotId) {
            next(badRequest('snapshotId must be a non-empty string'));
            return;
          }
          const single = await backup.verifySnapshot(snapshotId);
          res.json({ results: [single] });
          return;
        }
        const results = await backup.verifyAllSnapshots();
        res.json({ results });
      } catch (error) {
        next(error);
      }
    }
  );

  router.post(
    '/restore',
    async (
      req: Request<object, VaultRestoreResultDto, { snapshotId?: unknown; passphrase?: unknown }>,
      res: Response<VaultRestoreResultDto>,
      next: NextFunction
    ): Promise<void> => {
      try {
        const body = req.body as { snapshotId?: unknown; passphrase?: unknown } | undefined;
        const snapshotId = body?.snapshotId;
        const passphrase = body?.passphrase;
        if (typeof snapshotId !== 'string' || !snapshotId) {
          next(badRequest('snapshotId is required'));
          return;
        }
        if (passphrase !== undefined && typeof passphrase !== 'string') {
          next(badRequest('passphrase must be a string'));
          return;
        }
        const result = await backup.restoreSnapshot(snapshotId, passphrase);
        if (!result.success) {
          const status =
            result.errorCode === 'NOT_FOUND'
              ? 404
              : result.errorCode === 'INVALID_PASSPHRASE'
                ? 401
                : 400;
          res.status(status).json(result);
          return;
        }
        res.json(result);
      } catch (error) {
        next(error);
      }
    }
  );

  router.post(
    '/encryption/enable',
    async (
      req: Request<object, { ok: boolean; error?: string }, { passphrase?: unknown }>,
      res: Response<{ ok: boolean; error?: string }>,
      next: NextFunction
    ): Promise<void> => {
      try {
        const body = req.body as { passphrase?: unknown } | undefined;
        const passphrase = body?.passphrase;
        if (typeof passphrase !== 'string') {
          res.status(400).json({ ok: false, error: 'Passphrase is required' });
          return;
        }
        const result = await backup.enableEncryption(passphrase);
        if (!result.ok) {
          res.status(400).json(result);
          return;
        }
        // Immediately create an encrypted snapshot
        await backup.runBackup(true, 'manual');
        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    }
  );

  router.post(
    '/encryption/disable',
    async (
      req: Request<object, { ok: boolean; error?: string }, { passphrase?: unknown }>,
      res: Response<{ ok: boolean; error?: string }>,
      next: NextFunction
    ): Promise<void> => {
      try {
        const body = req.body as { passphrase?: unknown } | undefined;
        const passphrase = body?.passphrase;
        if (typeof passphrase !== 'string') {
          res.status(400).json({ ok: false, error: 'Passphrase is required' });
          return;
        }
        const result = await backup.disableEncryption(passphrase);
        if (!result.ok) {
          res.status(401).json(result);
          return;
        }
        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    }
  );

  router.post(
    '/encryption/unlock',
    (
      req: Request<object, { ok: boolean }, { passphrase?: unknown }>,
      res: Response<{ ok: boolean }>
    ): void => {
      const body = req.body as { passphrase?: unknown } | undefined;
      const passphrase = body?.passphrase;
      if (typeof passphrase !== 'string') {
        res.status(400).json({ ok: false });
        return;
      }
      const ok = backup.unlockWithPassphrase(passphrase);
      res.status(ok ? 200 : 401).json({ ok });
    }
  );

  router.post(
    '/validate-mirror-path',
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
        const result = await BackupService.validateCustomPath(
          rawPath,
          storage.getStoragePath(),
          backup.getBackupPath()
        );
        res.json(result);
      } catch (error) {
        next(error);
      }
    }
  );

  return router;
}
