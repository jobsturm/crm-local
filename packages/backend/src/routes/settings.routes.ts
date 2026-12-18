/**
 * Settings Routes
 *
 * GET  /api/settings - Get settings
 * PUT  /api/settings - Update settings
 * POST /api/settings/storage-path - Change storage path (migrate data)
 * POST /api/settings/reset - Reset all data
 */

import { Router, Request, Response, NextFunction } from 'express';
import type { StorageService } from '../services/storage.service.js';
import { BackupService } from '../services/backup.service.js';
import type { McpService } from '../services/mcp.service.js';
import type {
  SettingsDto,
  UpdateSettingsDto,
  SettingsResponseDto,
  ChangeStoragePathResponseDto,
  ResetDataResponseDto,
} from '@crm-local/shared';
import { DEFAULT_SETTINGS } from '@crm-local/shared';
import { badRequest } from '../middleware/error-handler.js';
import { assertSettingsPayload } from '../utils/validation.js';

interface ChangeStoragePathRequest {
  newPath: string;
  deleteOld?: boolean;
}

interface ResetDataRequest {
  confirmationText: string;
}

export function createSettingsRoutes(
  storage: StorageService,
  backup: BackupService,
  mcp?: McpService
): Router {
  const router = Router();

  // Get settings
  router.get('/', (_req: Request, res: Response<SettingsResponseDto>): void => {
    const db = storage.getDatabase();
    const settings: SettingsDto = {
      ...DEFAULT_SETTINGS,
      ...db.settings,
      storagePath: storage.getStoragePath(),
      updatedAt: db.settings.updatedAt,
    };
    res.json({ settings });
  });

  // Update settings
  router.put(
    '/',
    async (
      req: Request<object, SettingsResponseDto, UpdateSettingsDto>,
      res: Response<SettingsResponseDto>,
      next: NextFunction
    ): Promise<void> => {
      try {
        const data = assertSettingsPayload(req.body);
        const now = new Date().toISOString();

        if (data.useCustomBackupPath && data.customBackupPath) {
          const check = await BackupService.validateCustomPath(
            data.customBackupPath,
            storage.getStoragePath()
          );
          if (!check.ok) {
            next(badRequest(`Invalid customBackupPath: ${check.error ?? 'not-writable'}`));
            return;
          }
        }

        if (data.vaultMirrorEnabled && data.vaultMirrorPath) {
          const check = await BackupService.validateCustomPath(
            data.vaultMirrorPath,
            storage.getStoragePath(),
            backup.getBackupPath()
          );
          if (!check.ok) {
            next(badRequest(`Invalid vaultMirrorPath: ${check.error ?? 'not-writable'}`));
            return;
          }
        }

        await storage.updateDatabase((db) => {
          if (data.currency !== undefined) db.settings.currency = data.currency;
          if (data.currencySymbol !== undefined) db.settings.currencySymbol = data.currencySymbol;
          if (data.defaultTaxRate !== undefined) db.settings.defaultTaxRate = data.defaultTaxRate;
          if (data.defaultPaymentTermDays !== undefined) {
            db.settings.defaultPaymentTermDays = data.defaultPaymentTermDays;
          }
          if (data.offerPrefix !== undefined) db.settings.offerPrefix = data.offerPrefix;
          if (data.invoicePrefix !== undefined) db.settings.invoicePrefix = data.invoicePrefix;
          if (data.offerNumberFormat !== undefined) {
            db.settings.offerNumberFormat = data.offerNumberFormat;
          }
          if (data.invoiceNumberFormat !== undefined) {
            db.settings.invoiceNumberFormat = data.invoiceNumberFormat;
          }
          if (data.nextOfferNumber !== undefined) db.settings.nextOfferNumber = data.nextOfferNumber;
          if (data.nextInvoiceNumber !== undefined) {
            db.settings.nextInvoiceNumber = data.nextInvoiceNumber;
          }
          if (data.offerCountersByYear !== undefined) {
            db.settings.offerCountersByYear = data.offerCountersByYear;
          }
          if (data.invoiceCountersByYear !== undefined) {
            db.settings.invoiceCountersByYear = data.invoiceCountersByYear;
          }
          if (data.linkTitleToDocumentNumber !== undefined) {
            db.settings.linkTitleToDocumentNumber = data.linkTitleToDocumentNumber;
          }
          if (data.defaultIntroText !== undefined) {
            db.settings.defaultIntroText = data.defaultIntroText;
          }
          if (data.defaultNotesText !== undefined) {
            db.settings.defaultNotesText = data.defaultNotesText;
          }
          if (data.defaultFooterText !== undefined) {
            db.settings.defaultFooterText = data.defaultFooterText;
          }
          if (data.theme !== undefined) db.settings.theme = data.theme;
          if (data.language !== undefined) db.settings.language = data.language;
          if (data.dateFormat !== undefined) db.settings.dateFormat = data.dateFormat;
          if (data.fiscalYearStartMonth !== undefined) {
            db.settings.fiscalYearStartMonth = data.fiscalYearStartMonth;
          }
          if (data.backupEnabled !== undefined) db.settings.backupEnabled = data.backupEnabled;
          if (data.useCustomBackupPath !== undefined) {
            db.settings.useCustomBackupPath = data.useCustomBackupPath;
          }
          if (data.customBackupPath !== undefined) {
            db.settings.customBackupPath = data.customBackupPath;
          }
          if (data.vaultMirrorEnabled !== undefined) {
            db.settings.vaultMirrorEnabled = data.vaultMirrorEnabled;
          }
          if (data.vaultMirrorPath !== undefined) {
            db.settings.vaultMirrorPath = data.vaultMirrorPath;
          }
          if (data.mcpEnabled !== undefined) {
            db.settings.mcpEnabled = data.mcpEnabled;
          }
          if (data.mcpPort !== undefined) {
            db.settings.mcpPort = data.mcpPort;
          }
          if (data.mcpToken !== undefined) {
            db.settings.mcpToken = data.mcpToken;
          }

          if (data.labels) {
            db.settings.labels = {
              ...db.settings.labels,
              ...data.labels,
            };
          }

          db.settings.updatedAt = now;
        });

        if (
          mcp &&
          (data.mcpEnabled !== undefined ||
            data.mcpPort !== undefined ||
            data.mcpToken !== undefined)
        ) {
          await mcp.syncWithSettings();
        }

        const db = storage.getDatabase();
        const settings: SettingsDto = {
          ...DEFAULT_SETTINGS,
          ...db.settings,
          storagePath: storage.getStoragePath(),
          updatedAt: db.settings.updatedAt,
        };

        res.json({ settings });
      } catch (error) {
        next(error);
      }
    }
  );

  // Change storage path (migrate data to new location)
  router.post(
    '/storage-path',
    async (
      req: Request<object, ChangeStoragePathResponseDto, ChangeStoragePathRequest>,
      res: Response<ChangeStoragePathResponseDto>,
      next: NextFunction
    ): Promise<void> => {
      try {
        const { newPath, deleteOld = false } = req.body;

        if (!newPath || typeof newPath !== 'string' || newPath.trim().length === 0) {
          res.status(400).json({
            success: false,
            storagePath: storage.getStoragePath(),
            message: 'Invalid path provided',
          });
          return;
        }

        // Take a safety snapshot before migrating storage path
        await backup.runBackup(true, 'pre-migration').catch(() => undefined);

        try {
          const finalPath = await storage.migrateToNewPath(newPath, deleteOld);
          res.json({
            success: true,
            storagePath: finalPath,
            message: deleteOld
              ? 'Data moved to new location'
              : 'Data copied to new location (original files kept)',
          });
        } catch (err) {
          res.status(400).json({
            success: false,
            storagePath: storage.getStoragePath(),
            message: err instanceof Error ? err.message : 'Failed to migrate storage path',
          });
        }
      } catch (error) {
        next(error);
      }
    }
  );

  // Reset all data (takes an automatic pre-reset safety snapshot first)
  router.post(
    '/reset',
    async (
      req: Request<object, ResetDataResponseDto, ResetDataRequest>,
      res: Response<ResetDataResponseDto>,
      next: NextFunction
    ): Promise<void> => {
      try {
        const { confirmationText } = req.body;

        if (confirmationText !== 'I want to reset') {
          res.status(400).json({
            success: false,
            message: 'Invalid confirmation text. Please type "I want to reset" exactly.',
          });
          return;
        }

        // Create safety snapshot in Vault before wiping live data
        await backup.runBackup(true, 'pre-reset').catch(() => undefined);

        await storage.resetAllData();

        res.json({
          success: true,
          message: 'All data has been reset successfully.',
        });
      } catch (error) {
        next(error);
      }
    }
  );

  return router;
}
