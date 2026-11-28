/**
 * Storage Service
 *
 * Handles reading/writing the JSON database and document files.
 * Uses atomically for safe writes and an in-process async mutex to prevent
 * read-modify-write races.
 */

import { join, resolve, sep } from 'node:path';
import { mkdir, cp, rm, rename, unlink, access, constants } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { DatabaseDto, DocumentDto, DocumentFileDto } from '@crm-local/shared';
import {
  CURRENT_DATABASE_VERSION,
  createEmptyDatabase,
  createDocumentFile,
} from '@crm-local/shared';
import {
  writeJsonFile,
  safeReadJsonFile,
  fileExists,
  listSubdirectories,
  listJsonFiles,
  validateDocumentNumber,
} from '@crm-local/shared/utils';
import {
  runMigrations,
  needsMigration,
  assertCompatibleDatabaseVersion,
} from '../migrations/index.js';
import { migrateDocumentFile } from '../migrations/documents/recalculate-tax.js';
import { updatePersistedAppConfig } from '../utils/app-config.js';

export interface StorageInitializeHooks {
  onBeforeMigration?: () => Promise<void>;
  onCorruptDatabase?: (corruptBackupPath: string) => Promise<boolean>;
}

export class StorageService {
  private databasePath: string;
  private offersPath: string;
  private invoicesPath: string;
  private database: DatabaseDto | null = null;
  private writeQueue: Promise<void> = Promise.resolve();
  private recoveryNotice: string | null = null;

  constructor(private storagePath: string) {
    this.databasePath = join(storagePath, 'database.json');
    this.offersPath = join(storagePath, 'offers');
    this.invoicesPath = join(storagePath, 'invoices');
  }

  /**
   * Serialize critical read-modify-write operations in-process
   */
  async withLock<T>(fn: () => Promise<T>): Promise<T> {
    const previous = this.writeQueue;
    let release!: () => void;
    this.writeQueue = new Promise<void>((res) => {
      release = res;
    });
    await previous;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  getRecoveryNotice(): string | null {
    return this.recoveryNotice;
  }

  clearRecoveryNotice(): void {
    this.recoveryNotice = null;
  }

  private assertContainedPath(basePath: string, targetPath: string): void {
    const resolvedBase = resolve(basePath);
    const resolvedTarget = resolve(targetPath);
    const isWin = process.platform === 'win32';
    const baseCheck = isWin ? resolvedBase.toLowerCase() : resolvedBase;
    const targetCheck = isWin ? resolvedTarget.toLowerCase() : resolvedTarget;
    if (!targetCheck.startsWith(baseCheck + sep)) {
      throw new Error(`Refusing path outside storage directory: ${targetPath}`);
    }
  }

  /**
   * Initialize storage - create directories and load/create database
   */
  async initialize(hooks?: StorageInitializeHooks): Promise<void> {
    // Create directories
    await mkdir(this.storagePath, { recursive: true });
    await mkdir(this.offersPath, { recursive: true });
    await mkdir(this.invoicesPath, { recursive: true });

    // Load or create database
    if (fileExists(this.databasePath)) {
      const result = await safeReadJsonFile<DatabaseDto>(this.databasePath);
      if (result.success) {
        assertCompatibleDatabaseVersion(result.data.version);
        if (needsMigration(result.data.version)) {
          console.log(`Database version ${result.data.version} requires migration`);
          const preMigPath = join(
            this.storagePath,
            `database.json.pre-migration.${result.data.version}.bak`
          );
          await writeJsonFile(preMigPath, result.data);
          await hooks?.onBeforeMigration?.();
          this.database = runMigrations(result.data);
          await this.saveDatabase();
        } else {
          this.database = result.data;
        }
      } else {
        console.error('Failed to load database:', result.error);
        const corruptBackupPath = join(
          this.storagePath,
          `database.json.corrupt.${Date.now()}`
        );
        try {
          await rename(this.databasePath, corruptBackupPath);
        } catch {
          // Best effort move aside
        }
        const recovered = (await hooks?.onCorruptDatabase?.(corruptBackupPath)) ?? false;
        if (recovered) {
          const retry = await safeReadJsonFile<DatabaseDto>(this.databasePath);
          if (retry.success) {
            assertCompatibleDatabaseVersion(retry.data.version);
            this.database = needsMigration(retry.data.version)
              ? runMigrations(retry.data)
              : retry.data;
            this.recoveryNotice = 'Database was corrupted and automatically restored from the latest verified Vault snapshot.';
          } else {
            throw new Error('Failed to load database after Vault recovery');
          }
        } else {
          throw new Error(`Failed to load database: ${result.error.message}`);
        }
      }
    } else {
      // Create new empty database
      this.database = createEmptyDatabase();
      await this.saveDatabase();
    }

    await this.migrateDocumentFiles();
  }

  /**
   * Reload database from disk (used after Vault restore)
   */
  async reloadFromDisk(): Promise<void> {
    const result = await safeReadJsonFile<DatabaseDto>(this.databasePath);
    if (!result.success) {
      throw new Error(`Failed to reload database: ${result.error.message}`);
    }
    assertCompatibleDatabaseVersion(result.data.version);
    if (needsMigration(result.data.version)) {
      this.database = runMigrations(result.data);
      await this.saveDatabase();
    } else {
      this.database = result.data;
    }
  }

  private async migrateDocumentFiles(): Promise<void> {
    let scanned = 0;
    let migrated = 0;
    let failed = 0;

    for (const basePath of [this.offersPath, this.invoicesPath]) {
      const years = await listSubdirectories(basePath);
      for (const year of years) {
        const files = await listJsonFiles(join(basePath, year));
        for (const filePath of files) {
          scanned++;
          try {
            const result = await safeReadJsonFile<DocumentFileDto>(filePath);
            if (!result.success) {
              failed++;
              console.warn(`[document migration] Skipping unreadable file ${filePath}: ${result.error.message}`);
              continue;
            }
            const { file: migratedFile, changed } = migrateDocumentFile(result.data);
            if (changed) {
              await writeJsonFile(filePath, migratedFile);
              migrated++;
            }
          } catch (err) {
            failed++;
            console.error(`[document migration] Failed to migrate ${filePath}:`, err);
          }
        }
      }
    }

    if (migrated > 0 || failed > 0) {
      console.log(`[document migration] Scanned: ${scanned}, Migrated: ${migrated}, Failed: ${failed}`);
    }
  }

  /**
   * Get the current database
   */
  getDatabase(): DatabaseDto {
    if (!this.database) {
      throw new Error('Storage not initialized');
    }
    return this.database;
  }

  /**
   * Save the database to disk
   */
  async saveDatabase(): Promise<void> {
    if (!this.database) {
      throw new Error('Storage not initialized');
    }
    await writeJsonFile(this.databasePath, this.database);
  }

  /**
   * Update database atomically with in-memory rollback on disk failure
   */
  async updateDatabase(updater: (db: DatabaseDto) => void): Promise<void> {
    await this.withLock(async () => {
      if (!this.database) {
        throw new Error('Storage not initialized');
      }
      const snapshot = structuredClone(this.database);
      try {
        updater(this.database);
        await this.saveDatabase();
      } catch (err) {
        this.database = snapshot;
        throw err;
      }
    });
  }

  // ============================================================
  // Document File Operations
  // ============================================================

  /**
   * Get the file path for a document
   */
  getDocumentPath(documentType: 'offer' | 'invoice', year: string, documentNumber: string): string {
    const validation = validateDocumentNumber(documentNumber);
    if (!validation.valid) {
      throw new Error(validation.error ?? 'Invalid document number');
    }
    const basePath = documentType === 'offer' ? this.offersPath : this.invoicesPath;
    const targetPath = join(basePath, year, `${documentNumber}.json`);
    this.assertContainedPath(basePath, targetPath);
    return targetPath;
  }

  /**
   * Save a document to disk
   */
  async saveDocument(document: DocumentDto): Promise<void> {
    const validation = validateDocumentNumber(document.documentNumber);
    if (!validation.valid) {
      throw new Error(validation.error ?? 'Invalid document number');
    }
    const year = new Date(document.createdAt).getUTCFullYear().toString();
    const basePath = document.documentType === 'offer' ? this.offersPath : this.invoicesPath;
    const yearPath = join(basePath, year);
    const filePath = join(yearPath, `${document.documentNumber}.json`);
    this.assertContainedPath(basePath, filePath);

    await mkdir(yearPath, { recursive: true });
    const fileData: DocumentFileDto = createDocumentFile(document);
    await writeJsonFile(filePath, fileData);
  }

  /**
   * Find the exact disk path of a document by ID
   */
  async findDocumentPathById(
    documentType: 'offer' | 'invoice',
    documentId: string
  ): Promise<{ document: DocumentDto; filePath: string } | null> {
    const basePath = documentType === 'offer' ? this.offersPath : this.invoicesPath;
    const years = await listSubdirectories(basePath);

    for (const year of years) {
      const files = await listJsonFiles(join(basePath, year));
      for (const filePath of files) {
        const result = await safeReadJsonFile<Partial<DocumentFileDto>>(filePath);
        if (!result.success) {
          console.warn(`[storage] Failed to read document file ${filePath}: ${result.error.message}`);
          continue;
        }
        const doc = result.data.document;
        if (doc && typeof doc.id === 'string' && doc.id === documentId) {
          return { document: doc, filePath };
        }
      }
    }

    return null;
  }

  /**
   * Load a document from disk by searching all year directories
   */
  async loadDocument(
    documentType: 'offer' | 'invoice',
    documentId: string
  ): Promise<DocumentDto | null> {
    const found = await this.findDocumentPathById(documentType, documentId);
    return found?.document ?? null;
  }

  /**
   * Load a document by document number
   */
  async loadDocumentByNumber(
    documentType: 'offer' | 'invoice',
    documentNumber: string
  ): Promise<DocumentDto | null> {
    const validation = validateDocumentNumber(documentNumber);
    if (!validation.valid) {
      return null;
    }
    const basePath = documentType === 'offer' ? this.offersPath : this.invoicesPath;
    const years = await listSubdirectories(basePath);

    for (const year of years) {
      const filePath = join(basePath, year, `${documentNumber}.json`);
      this.assertContainedPath(basePath, filePath);
      if (fileExists(filePath)) {
        const result = await safeReadJsonFile<Partial<DocumentFileDto>>(filePath);
        if (result.success && result.data.document) {
          return result.data.document;
        }
      }
    }

    return null;
  }

  /**
   * Check whether a document number already exists for a given document type
   */
  async documentNumberExists(
    documentType: 'offer' | 'invoice',
    documentNumber: string,
    excludeId?: string
  ): Promise<boolean> {
    const existing = await this.loadDocumentByNumber(documentType, documentNumber);
    if (!existing) return false;
    return excludeId ? existing.id !== excludeId : true;
  }

  /**
   * Delete a document file by ID lookup (fallback to UTC year path)
   */
  async deleteDocument(document: DocumentDto): Promise<void> {
    const found = await this.findDocumentPathById(document.documentType, document.id);
    if (found) {
      await unlink(found.filePath);
      return;
    }
    const year = new Date(document.createdAt).getUTCFullYear().toString();
    const basePath = document.documentType === 'offer' ? this.offersPath : this.invoicesPath;
    const filePath = join(basePath, year, `${document.documentNumber}.json`);
    this.assertContainedPath(basePath, filePath);
    await unlink(filePath);
  }

  /**
   * Delete a specific document file path safely inside storage
   */
  async deleteDocumentFile(documentType: 'offer' | 'invoice', filePath: string): Promise<void> {
    const basePath = documentType === 'offer' ? this.offersPath : this.invoicesPath;
    this.assertContainedPath(basePath, filePath);
    if (fileExists(filePath)) {
      await unlink(filePath);
    }
  }

  /**
   * List all documents of a type
   */
  async listDocuments(documentType?: 'offer' | 'invoice'): Promise<DocumentDto[]> {
    const documents: DocumentDto[] = [];
    const types = documentType ? [documentType] : (['offer', 'invoice'] as const);

    for (const type of types) {
      const basePath = type === 'offer' ? this.offersPath : this.invoicesPath;
      const years = await listSubdirectories(basePath);

      for (const year of years) {
        const files = await listJsonFiles(join(basePath, year));
        for (const filePath of files) {
          const result = await safeReadJsonFile<Partial<DocumentFileDto>>(filePath);
          if (!result.success) {
            console.warn(`[storage] Skipping unreadable document ${filePath}: ${result.error.message}`);
            continue;
          }
          const doc = result.data.document;
          if (!doc || typeof doc.createdAt !== 'string') {
            console.warn(`[storage] Skipping malformed document wrapper in ${filePath}`);
            continue;
          }
          documents.push(doc);
        }
      }
    }

    // Sort by createdAt descending (newest first)
    return documents.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  /**
   * Get the current storage path
   */
  getStoragePath(): string {
    return this.storagePath;
  }

  /**
   * Check whether a target path (or its nearest existing ancestor) is writable
   */
  private async checkPathWritable(targetPath: string): Promise<void> {
    const resolved = resolve(targetPath);
    if (fileExists(resolved)) {
      await access(resolved, constants.W_OK);
      return;
    }
    let ancestor = dirname(resolved);
    while (ancestor !== dirname(ancestor)) {
      if (fileExists(ancestor)) {
        await access(ancestor, constants.W_OK);
        return;
      }
      ancestor = dirname(ancestor);
    }
    throw new Error(`Destination path is not writable: ${targetPath}`);
  }

  /**
   * Migrate all data to a new storage path safely and persist across restarts
   */
  async migrateToNewPath(newPath: string, deleteOld: boolean = false): Promise<string> {
    return this.withLock(async () => {
      const resolvedOld = resolve(this.storagePath);
      const resolvedNew = resolve(newPath);
      const isWin = process.platform === 'win32';
      const oldCmp = isWin ? resolvedOld.toLowerCase() : resolvedOld;
      const newCmp = isWin ? resolvedNew.toLowerCase() : resolvedNew;

      if (newCmp === oldCmp) {
        throw new Error('New path is the same as current path');
      }
      if (newCmp.startsWith(oldCmp + sep)) {
        throw new Error('New path cannot be inside the current storage directory');
      }
      if (oldCmp.startsWith(newCmp + sep)) {
        throw new Error('New path cannot be a parent of the current storage directory');
      }

      await this.checkPathWritable(resolvedNew);

      const oldStoragePath = this.storagePath;
      const newDatabasePath = join(resolvedNew, 'database.json');
      const newOffersPath = join(resolvedNew, 'offers');
      const newInvoicesPath = join(resolvedNew, 'invoices');

      await mkdir(resolvedNew, { recursive: true });
      await mkdir(newOffersPath, { recursive: true });
      await mkdir(newInvoicesPath, { recursive: true });

      if (fileExists(this.databasePath)) {
        await cp(this.databasePath, newDatabasePath);
      }
      if (fileExists(this.offersPath)) {
        await cp(this.offersPath, newOffersPath, { recursive: true });
      }
      if (fileExists(this.invoicesPath)) {
        await cp(this.invoicesPath, newInvoicesPath, { recursive: true });
      }

      // Preserve legacy in-storage backups folder if present
      const oldBackupsPath = join(oldStoragePath, 'backups');
      if (fileExists(oldBackupsPath)) {
        await cp(oldBackupsPath, join(resolvedNew, 'backups'), { recursive: true });
      }

      // Verify copied database before switching
      if (fileExists(newDatabasePath)) {
        const verified = await safeReadJsonFile<DatabaseDto>(newDatabasePath);
        if (!verified.success) {
          throw new Error(`Verification of migrated database failed: ${verified.error.message}`);
        }
      }

      // Update internal paths
      this.storagePath = resolvedNew;
      this.databasePath = newDatabasePath;
      this.offersPath = newOffersPath;
      this.invoicesPath = newInvoicesPath;

      // Persist new storagePath for future app launches
      await updatePersistedAppConfig({ storagePath: resolvedNew });

      if (deleteOld) {
        try {
          await rm(oldStoragePath, { recursive: true, force: true });
        } catch (e) {
          console.warn('Failed to delete old storage path:', e);
        }
      }

      return resolvedNew;
    });
  }

  /**
   * Reset all data - delete everything and start fresh
   */
  async resetAllData(): Promise<void> {
    await this.withLock(async () => {
      await rm(this.offersPath, { recursive: true, force: true });
      await rm(this.invoicesPath, { recursive: true, force: true });

      await mkdir(this.offersPath, { recursive: true });
      await mkdir(this.invoicesPath, { recursive: true });

      this.database = {
        ...createEmptyDatabase(),
        version: CURRENT_DATABASE_VERSION,
      };
      await this.saveDatabase();
    });
  }
}
