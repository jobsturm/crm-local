/**
 * Data Vault & Backup Service
 *
 * Provides tamper-evident, atomic snapshots with:
 * - Staging directory -> SHA-256 manifest verification -> atomic rename
 * - Optional AES-256-GCM passphrase encryption (zero plaintext on disk when enabled)
 * - Fixed decimal Euro CSV exports (when unencrypted)
 * - Grandfather-Father-Son (GFS) retention + safety snapshot preservation
 * - Optional secondary mirror folder sync (e.g. iCloud/Dropbox/external drive)
 * - Verified one-click restore & automatic corrupt-DB recovery
 */

import { join, resolve, sep, dirname, relative } from 'node:path';
import {
  mkdir,
  rm,
  writeFile,
  readFile,
  readdir,
  rename,
  access,
  constants,
  stat,
  cp,
} from 'node:fs/promises';
import { existsSync } from 'node:fs';
import type {
  CustomerDto,
  ProductDto,
  DocumentDto,
  DatabaseDto,
  VaultSnapshotReason,
  VaultManifestDto,
  VaultSnapshotSummaryDto,
  VaultVerifyResultDto,
  VaultStatusDto,
  VaultRunResultDto,
  VaultRestoreResultDto,
  VaultFileEntryDto,
  VaultSnapshotStatsDto,
} from '@crm-local/shared';
import { roundCurrency, createDocumentFile } from '@crm-local/shared';
import {
  writeJsonFile,
  safeReadJsonFile,
  listSubdirectories,
  validateDocumentNumber,
} from '@crm-local/shared/utils';
import { generateCsv } from '../utils/csv.js';
import type { StorageService } from './storage.service.js';
import {
  sha256File,
  computeManifestHash,
  createPassphraseCheck,
  verifyPassphraseCheck,
  encryptVaultPayload,
  decryptVaultPayload,
} from './vault-crypto.js';
import { assertCompatibleDatabaseVersion } from '../migrations/index.js';

interface LastBackupState {
  lastBackupTimestamp: number;
  lastBackupFolder: string;
}

interface EncryptedVaultBundle {
  database: DatabaseDto;
  offers: DocumentDto[];
  invoices: DocumentDto[];
}

const TIMESTAMP_FOLDER_RE = /^\d{4}-\d{2}-\d{2}T/;
const SAFETY_REASONS = new Set<VaultSnapshotReason>([
  'pre-reset',
  'pre-migration',
  'pre-restore',
  'pre-update',
]);

export interface BackupServiceOptions {
  defaultVaultPath?: string;
  appVersion?: string;
}

export class BackupService {
  private backupInProgress = false;
  private activeBackupPromise: Promise<VaultRunResultDto> | null = null;
  private intervalHandle: NodeJS.Timeout | null = null;
  private sessionPassphrase: string | null = null;
  private lastMirrorWarning: string | null = null;
  private readonly defaultVaultPath?: string;
  private readonly appVersion: string;

  constructor(
    private readonly storage: StorageService,
    options: BackupServiceOptions = {}
  ) {
    this.defaultVaultPath = options.defaultVaultPath ?? process.env.CRM_VAULT_PATH;
    this.appVersion = options.appVersion ?? process.env.CRM_APP_VERSION ?? '1.4.0';

    const envPassphrase = process.env.CRM_VAULT_PASSPHRASE;
    if (envPassphrase && envPassphrase.length > 0) {
      this.sessionPassphrase = envPassphrase;
    }
  }

  getBackupPath(): string {
    const db = this.storage.getDatabase();
    const settings = db.settings;
    if (settings.useCustomBackupPath && settings.customBackupPath) {
      return settings.customBackupPath;
    }
    if (this.defaultVaultPath && this.defaultVaultPath.trim().length > 0) {
      return this.defaultVaultPath;
    }
    return join(this.storage.getStoragePath(), 'backups');
  }

  /**
   * Resolve a Vault path even before StorageService has loaded database.json
   * (used for corrupt-DB auto-recovery during startup).
   */
  private getRecoverySearchPaths(): string[] {
    const paths: string[] = [];
    if (this.defaultVaultPath && this.defaultVaultPath.trim().length > 0) {
      paths.push(this.defaultVaultPath);
    }
    paths.push(join(this.storage.getStoragePath(), 'backups'));
    return [...new Set(paths)];
  }

  static async validateCustomPath(
    path: string,
    storagePath: string,
    disallowPath?: string
  ): Promise<{ ok: boolean; error?: 'not-writable' | 'inside-storage' | 'same-as-vault' | 'invalid-path' }> {
    if (typeof path !== 'string' || path.trim().length === 0) {
      return { ok: false, error: 'invalid-path' };
    }
    const resolvedPath = resolve(path);
    const resolvedStorage = resolve(storagePath);
    const isWin = process.platform === 'win32';
    const pathCmp = isWin ? resolvedPath.toLowerCase() : resolvedPath;
    const storageCmp = isWin ? resolvedStorage.toLowerCase() : resolvedStorage;

    if (pathCmp === storageCmp || pathCmp.startsWith(storageCmp + sep)) {
      return { ok: false, error: 'inside-storage' };
    }

    if (disallowPath) {
      const resolvedDisallow = resolve(disallowPath);
      const disallowCmp = isWin ? resolvedDisallow.toLowerCase() : resolvedDisallow;
      if (pathCmp === disallowCmp || pathCmp.startsWith(disallowCmp + sep)) {
        return { ok: false, error: 'same-as-vault' };
      }
    }

    try {
      if (existsSync(resolvedPath)) {
        await access(resolvedPath, constants.W_OK);
        return { ok: true };
      }
      let ancestor = dirname(resolvedPath);
      while (ancestor !== dirname(ancestor)) {
        if (existsSync(ancestor)) {
          await access(ancestor, constants.W_OK);
          return { ok: true };
        }
        ancestor = dirname(ancestor);
      }
      return { ok: false, error: 'not-writable' };
    } catch {
      return { ok: false, error: 'not-writable' };
    }
  }

  setSessionPassphrase(passphrase: string | null): void {
    this.sessionPassphrase = passphrase && passphrase.length > 0 ? passphrase : null;
  }

  isEncryptionUnlocked(): boolean {
    const db = this.storage.getDatabase();
    if (!db.settings.vaultEncryptionEnabled) return true;
    if (!this.sessionPassphrase) return false;
    if (db.settings.vaultEncryptionSalt && db.settings.vaultEncryptionCheck) {
      return verifyPassphraseCheck(
        this.sessionPassphrase,
        db.settings.vaultEncryptionSalt,
        db.settings.vaultEncryptionCheck
      );
    }
    return true;
  }

  async enableEncryption(passphrase: string): Promise<{ ok: boolean; error?: string }> {
    if (!passphrase || passphrase.length < 8) {
      return { ok: false, error: 'Passphrase must be at least 8 characters' };
    }
    const { salt, check } = createPassphraseCheck(passphrase);
    await this.storage.updateDatabase((db) => {
      db.settings.vaultEncryptionEnabled = true;
      db.settings.vaultEncryptionSalt = salt;
      db.settings.vaultEncryptionCheck = check;
      db.settings.updatedAt = new Date().toISOString();
    });
    this.sessionPassphrase = passphrase;
    return { ok: true };
  }

  async disableEncryption(passphrase: string): Promise<{ ok: boolean; error?: string }> {
    const db = this.storage.getDatabase();
    if (
      db.settings.vaultEncryptionEnabled &&
      db.settings.vaultEncryptionSalt &&
      db.settings.vaultEncryptionCheck
    ) {
      const valid = verifyPassphraseCheck(
        passphrase,
        db.settings.vaultEncryptionSalt,
        db.settings.vaultEncryptionCheck
      );
      if (!valid) {
        return { ok: false, error: 'Invalid passphrase' };
      }
    }
    await this.storage.updateDatabase((database) => {
      database.settings.vaultEncryptionEnabled = false;
      database.settings.vaultEncryptionSalt = undefined;
      database.settings.vaultEncryptionCheck = undefined;
      database.settings.updatedAt = new Date().toISOString();
    });
    this.sessionPassphrase = null;
    return { ok: true };
  }

  unlockWithPassphrase(passphrase: string): boolean {
    const db = this.storage.getDatabase();
    if (!db.settings.vaultEncryptionEnabled) {
      return true;
    }
    if (db.settings.vaultEncryptionSalt && db.settings.vaultEncryptionCheck) {
      const valid = verifyPassphraseCheck(
        passphrase,
        db.settings.vaultEncryptionSalt,
        db.settings.vaultEncryptionCheck
      );
      if (!valid) return false;
    }
    this.sessionPassphrase = passphrase;
    return true;
  }

  private async collectAllFilesRecursive(
    rootDir: string,
    currentDir: string = rootDir
  ): Promise<string[]> {
    const entries = await readdir(currentDir, { withFileTypes: true });
    const files: string[] = [];
    for (const entry of entries) {
      const fullPath = join(currentDir, entry.name);
      if (entry.isDirectory()) {
        files.push(...(await this.collectAllFilesRecursive(rootDir, fullPath)));
      } else if (entry.isFile()) {
        files.push(relative(rootDir, fullPath).split(sep).join('/'));
      }
    }
    return files.sort();
  }

  private async buildSnapshotFilesAndVerify(
    snapshotDir: string,
    meta: {
      id: string;
      createdAt: string;
      databaseVersion: string;
      reason: VaultSnapshotReason;
      encrypted: boolean;
      encryption?: VaultManifestDto['encryption'];
      stats: VaultSnapshotStatsDto;
    }
  ): Promise<VaultManifestDto> {
    const relPaths = await this.collectAllFilesRecursive(snapshotDir);
    const fileEntries: VaultFileEntryDto[] = [];
    let totalBytes = 0;

    for (const relPath of relPaths) {
      if (relPath === 'manifest.json') continue;
      const fullPath = join(snapshotDir, relPath);
      const [sha256, info] = await Promise.all([sha256File(fullPath), stat(fullPath)]);
      totalBytes += info.size;
      fileEntries.push({
        path: relPath,
        sha256,
        size: info.size,
      });
    }

    const stats: VaultSnapshotStatsDto = {
      ...meta.stats,
      totalBytes,
    };

    const manifestHash = computeManifestHash({
      schemaVersion: 1,
      id: meta.id,
      createdAt: meta.createdAt,
      appVersion: this.appVersion,
      databaseVersion: meta.databaseVersion,
      reason: meta.reason,
      encrypted: meta.encrypted,
      files: fileEntries,
    });

    const manifest: VaultManifestDto = {
      schemaVersion: 1,
      id: meta.id,
      createdAt: meta.createdAt,
      appVersion: this.appVersion,
      databaseVersion: meta.databaseVersion,
      reason: meta.reason,
      encrypted: meta.encrypted,
      encryption: meta.encryption,
      stats,
      files: fileEntries,
      manifestHash,
    };

    await writeJsonFile(join(snapshotDir, 'manifest.json'), manifest);
    return manifest;
  }

  async verifySnapshotDir(snapshotDir: string, snapshotId: string): Promise<VaultVerifyResultDto> {
    const errors: string[] = [];
    const manifestPath = join(snapshotDir, 'manifest.json');
    if (!existsSync(manifestPath)) {
      return {
        snapshotId,
        valid: false,
        checkedFiles: 0,
        errors: ['manifest.json is missing'],
      };
    }

    const manifestResult = await safeReadJsonFile<VaultManifestDto>(manifestPath);
    if (!manifestResult.success) {
      return {
        snapshotId,
        valid: false,
        checkedFiles: 0,
        errors: [`Invalid manifest.json: ${manifestResult.error.message}`],
      };
    }

    const manifest = manifestResult.data;
    const expectedHash = computeManifestHash({
      schemaVersion: manifest.schemaVersion,
      id: manifest.id,
      createdAt: manifest.createdAt,
      appVersion: manifest.appVersion,
      databaseVersion: manifest.databaseVersion,
      reason: manifest.reason,
      encrypted: manifest.encrypted,
      files: manifest.files,
    });

    if (expectedHash !== manifest.manifestHash) {
      errors.push('Manifest hash mismatch (manifest may have been tampered with)');
    }

    let checkedFiles = 0;
    for (const entry of manifest.files) {
      const target = join(snapshotDir, entry.path);
      if (!existsSync(target)) {
        errors.push(`Missing file: ${entry.path}`);
        continue;
      }
      const [actualSha, info] = await Promise.all([sha256File(target), stat(target)]);
      if (info.size !== entry.size) {
        errors.push(`Size mismatch for ${entry.path}: expected ${entry.size}, got ${info.size}`);
      } else if (actualSha !== entry.sha256) {
        errors.push(`SHA-256 mismatch for ${entry.path}`);
      }
      checkedFiles++;
    }

    return {
      snapshotId,
      valid: errors.length === 0,
      checkedFiles,
      errors,
    };
  }

  async verifySnapshot(snapshotId: string): Promise<VaultVerifyResultDto> {
    const backupPath = this.getBackupPath();
    const snapshotDir = join(backupPath, snapshotId);
    if (!existsSync(snapshotDir)) {
      return {
        snapshotId,
        valid: false,
        checkedFiles: 0,
        errors: ['Snapshot directory not found'],
      };
    }
    return this.verifySnapshotDir(snapshotDir, snapshotId);
  }

  async verifyAllSnapshots(): Promise<VaultVerifyResultDto[]> {
    const snapshots = await this.listBackups();
    const results: VaultVerifyResultDto[] = [];
    for (const snap of snapshots) {
      results.push(await this.verifySnapshot(snap.timestamp));
    }
    return results;
  }

  async runBackup(
    force = false,
    reason: VaultSnapshotReason = force ? 'manual' : 'scheduled'
  ): Promise<VaultRunResultDto> {
    if (this.backupInProgress) {
      return { success: false, error: 'in-progress' };
    }
    this.backupInProgress = true;
    const promise = this.executeRunBackup(force, reason);
    this.activeBackupPromise = promise;
    try {
      return await promise;
    } finally {
      this.backupInProgress = false;
      this.activeBackupPromise = null;
    }
  }

  private async executeRunBackup(
    force: boolean,
    reason: VaultSnapshotReason
  ): Promise<VaultRunResultDto> {
    let stagingDir: string | null = null;

    try {
      // Acquire storage lock briefly to capture a consistent, non-torn snapshot
      const captured = await this.storage.withLock(async () => {
        const db = structuredClone(this.storage.getDatabase());
        const documents = await this.storage.listDocuments();
        return { db, documents };
      });

      const { db, documents } = captured;
      const settings = db.settings;

      if (!force && settings.backupEnabled === false) {
        return { success: false, error: 'disabled' };
      }

      const customers = db.customers;
      const products = db.products;
      if (!force && customers.length === 0 && products.length === 0 && documents.length === 0) {
        return { success: false, error: 'empty' };
      }

      const encrypted = Boolean(settings.vaultEncryptionEnabled);
      if (encrypted && !this.isEncryptionUnlocked()) {
        return { success: false, error: 'vault-locked' };
      }

      const backupPath = this.getBackupPath();
      const createdAt = new Date().toISOString();
      const baseTimestamp = createdAt.replace(/[:.]/g, '-');
      let snapshotId = baseTimestamp;
      let counter = 1;
      while (existsSync(join(backupPath, snapshotId))) {
        snapshotId = `${baseTimestamp}-${counter}`;
        counter++;
      }

      const stagingRoot = join(backupPath, '.staging');
      stagingDir = join(stagingRoot, `${snapshotId}.tmp`);
      const finalDir = join(backupPath, snapshotId);

      await mkdir(stagingDir, { recursive: true });

      const offers = documents.filter((d) => d.documentType === 'offer');
      const invoices = documents.filter((d) => d.documentType === 'invoice');

      let encryptionMeta: VaultManifestDto['encryption'];
      if (encrypted) {
        const bundle: EncryptedVaultBundle = {
          database: db,
          offers,
          invoices,
        };
        const rawBuf = Buffer.from(JSON.stringify(bundle), 'utf-8');
        const { ciphertext, metadata } = encryptVaultPayload(rawBuf, this.sessionPassphrase as string);
        encryptionMeta = metadata;
        await writeFile(join(stagingDir, 'vault.enc'), ciphertext);
      } else {
        // Write individual document JSON files into staging
        for (const doc of documents) {
          const year = new Date(doc.createdAt).getUTCFullYear().toString();
          const subdir = doc.documentType === 'offer' ? 'offers' : 'invoices';
          const docDir = join(stagingDir, subdir, year);
          await mkdir(docDir, { recursive: true });
          await writeJsonFile(
            join(docDir, `${doc.documentNumber}.json`),
            createDocumentFile(doc)
          );
        }

        // Write fixed-decimal Euro CSV files
        await this.writeCsvFiles(stagingDir, customers, products, documents);

        // Write database.json snapshot
        await writeJsonFile(join(stagingDir, 'database.json'), db);
      }

      const manifest = await this.buildSnapshotFilesAndVerify(stagingDir, {
        id: snapshotId,
        createdAt,
        databaseVersion: db.version,
        reason,
        encrypted,
        encryption: encryptionMeta,
        stats: {
          customers: customers.length,
          products: products.length,
          invoices: invoices.length,
          offers: offers.length,
          totalBytes: 0,
        },
      });

      // Verify staged snapshot before promoting
      const verifyCheck = await this.verifySnapshotDir(stagingDir, snapshotId);
      if (!verifyCheck.valid) {
        throw new Error(`Staged snapshot failed verification: ${verifyCheck.errors.join('; ')}`);
      }

      // Atomic promotion into vault
      await rename(stagingDir, finalDir);
      stagingDir = null;

      // Update .last-backup.json
      const lastBackupFile = join(backupPath, '.last-backup.json');
      await writeJsonFile(lastBackupFile, {
        lastBackupTimestamp: Date.now(),
        lastBackupFolder: snapshotId,
      } satisfies LastBackupState);

      // Apply GFS retention
      await this.rotate(backupPath, 30);

      // Sync to optional secondary mirror
      let mirrorWarning: string | undefined;
      if (settings.vaultMirrorEnabled && settings.vaultMirrorPath) {
        mirrorWarning = await this.syncSnapshotToMirror(
          finalDir,
          snapshotId,
          settings.vaultMirrorPath
        );
      } else {
        this.lastMirrorWarning = null;
      }

      const summary: VaultSnapshotSummaryDto = {
        id: snapshotId,
        createdAt: manifest.createdAt,
        reason: manifest.reason,
        encrypted: manifest.encrypted,
        stats: manifest.stats,
        path: finalDir,
        mirrored: Boolean(settings.vaultMirrorEnabled && settings.vaultMirrorPath && !mirrorWarning),
      };

      console.log(`[vault] Snapshot created (${reason}): ${finalDir}`);
      return {
        success: true,
        snapshot: summary,
        path: finalDir,
        timestamp: snapshotId,
        mirrorWarning,
      };
    } catch (error) {
      if (stagingDir) {
        await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
      }
      console.error('[vault] Snapshot failed:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  }

  private async syncSnapshotToMirror(
    sourceDir: string,
    snapshotId: string,
    mirrorPath: string
  ): Promise<string | undefined> {
    let mirrorStaging: string | null = null;
    try {
      const check = await BackupService.validateCustomPath(
        mirrorPath,
        this.storage.getStoragePath(),
        this.getBackupPath()
      );
      if (!check.ok) {
        const msg = `Mirror path invalid: ${check.error ?? 'not-writable'}`;
        this.lastMirrorWarning = msg;
        return msg;
      }

      mirrorStaging = join(mirrorPath, '.staging', `${snapshotId}.tmp`);
      const mirrorFinal = join(mirrorPath, snapshotId);
      await mkdir(dirname(mirrorStaging), { recursive: true });
      await cp(sourceDir, mirrorStaging, { recursive: true });
      const verify = await this.verifySnapshotDir(mirrorStaging, snapshotId);
      if (!verify.valid) {
        throw new Error(`Mirrored snapshot failed verification: ${verify.errors.join('; ')}`);
      }
      await rename(mirrorStaging, mirrorFinal);
      mirrorStaging = null;

      await this.rotate(mirrorPath, 30);
      this.lastMirrorWarning = null;
      return undefined;
    } catch (err) {
      if (mirrorStaging) {
        await rm(mirrorStaging, { recursive: true, force: true }).catch(() => undefined);
      }
      const msg = err instanceof Error ? err.message : 'Mirror sync failed';
      this.lastMirrorWarning = msg;
      console.warn('[vault] Mirror sync warning:', msg);
      return msg;
    }
  }

  private async writeCsvFiles(
    backupFolder: string,
    customers: CustomerDto[],
    products: ProductDto[],
    documents: DocumentDto[]
  ): Promise<void> {
    // Monetary values are stored in major currency units (e.g. Euros), NOT cents
    const money = (amount: number): string => roundCurrency(amount).toFixed(2);
    const isoDate = (iso: string): string => (typeof iso === 'string' ? iso.slice(0, 10) : '');

    const customerRows = customers.map((c) => [
      c.id,
      c.name,
      c.email,
      c.phone,
      c.company ?? '',
      c.address?.street ?? '',
      c.address?.city ?? '',
      c.address?.postalCode ?? '',
      c.address?.country ?? '',
      isoDate(c.createdAt),
    ]);
    await writeFile(
      join(backupFolder, 'customers.csv'),
      generateCsv(
        ['id', 'name', 'email', 'phone', 'company', 'street', 'city', 'postalCode', 'country', 'createdAt'],
        customerRows
      ),
      'utf-8'
    );

    const productRows = products.map((p) => [
      p.id,
      p.description,
      money(p.defaultPrice),
      isoDate(p.createdAt),
    ]);
    await writeFile(
      join(backupFolder, 'products.csv'),
      generateCsv(['id', 'description', 'defaultPrice', 'createdAt'], productRows),
      'utf-8'
    );

    const invoices = documents.filter((d) => d.documentType === 'invoice');
    const offers = documents.filter((d) => d.documentType === 'offer');

    const docRow = (d: DocumentDto): (string | number)[] => [
      d.documentNumber,
      d.customer.name,
      d.status,
      money(d.subtotal),
      String(d.taxRate),
      money(d.taxAmount),
      money(d.total),
      isoDate(d.createdAt),
      isoDate(d.dueDate),
    ];
    const docHeaders = [
      'documentNumber',
      'customerName',
      'status',
      'subtotal',
      'taxRate',
      'taxAmount',
      'total',
      'createdAt',
      'dueDate',
    ];

    await writeFile(
      join(backupFolder, 'invoices.csv'),
      generateCsv(docHeaders, invoices.map(docRow)),
      'utf-8'
    );
    await writeFile(
      join(backupFolder, 'offers.csv'),
      generateCsv(docHeaders, offers.map(docRow)),
      'utf-8'
    );

    const itemRows: (string | number)[][] = [];
    for (const doc of documents) {
      for (const item of doc.items) {
        itemRows.push([
          doc.documentNumber,
          doc.documentType,
          item.description,
          item.quantity,
          money(item.unitPrice),
          money(item.total),
        ]);
      }
    }
    await writeFile(
      join(backupFolder, 'document-items.csv'),
      generateCsv(
        ['documentNumber', 'documentType', 'description', 'quantity', 'unitPrice', 'total'],
        itemRows
      ),
      'utf-8'
    );
  }

  private getIsoWeekKey(dateStr: string): string {
    const date = new Date(dateStr);
    if (Number.isNaN(date.getTime())) return dateStr.slice(0, 10);
    const utc = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
    const dayNum = utc.getUTCDay() || 7;
    utc.setUTCDate(utc.getUTCDate() + 4 - dayNum);
    const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
    const weekNo = Math.ceil(((utc.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
    return `${utc.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
  }

  /**
   * Grandfather-Father-Son (GFS) + Safety Snapshot rotation:
   * - Keeps newest `maxCount` (default 30) overall snapshots
   * - When multiple days/weeks/months exist, prioritizes keeping:
   *   - up to 5 newest safety snapshots (pre-reset/pre-migration/pre-restore/pre-update)
   *   - up to 14 newest daily snapshots
   *   - up to 8 newest weekly snapshots
   *   - up to 12 newest monthly snapshots
   * - Never exceeds `maxCount` same-day non-safety snapshots so rapid/test runs cap at 30.
   */
  private async rotate(backupPath: string, maxCount: number): Promise<void> {
    try {
      const subdirs = await listSubdirectories(backupPath);
      const timestampFolders = subdirs
        .filter((d) => TIMESTAMP_FOLDER_RE.test(d))
        .sort()
        .reverse();

      if (timestampFolders.length <= maxCount) {
        return;
      }

      const entries: Array<{
        folder: string;
        createdAt: string;
        reason: VaultSnapshotReason;
      }> = [];

      for (const folder of timestampFolders) {
        const manifestRes = await safeReadJsonFile<VaultManifestDto>(
          join(backupPath, folder, 'manifest.json')
        );
        if (manifestRes.success) {
          entries.push({
            folder,
            createdAt: manifestRes.data.createdAt,
            reason: manifestRes.data.reason,
          });
        } else {
          entries.push({
            folder,
            createdAt: folder.slice(0, 10),
            reason: 'manual',
          });
        }
      }

      const keep = new Set<string>();

      // Keep up to 5 safety snapshots
      let safetyCount = 0;
      for (const entry of entries) {
        if (SAFETY_REASONS.has(entry.reason) && safetyCount < 5) {
          keep.add(entry.folder);
          safetyCount++;
        }
      }

      // GFS buckets
      const dailyBuckets = new Set<string>();
      const weeklyBuckets = new Set<string>();
      const monthlyBuckets = new Set<string>();

      for (const entry of entries) {
        const dayKey = entry.createdAt.slice(0, 10);
        const weekKey = this.getIsoWeekKey(entry.createdAt);
        const monthKey = entry.createdAt.slice(0, 7);

        if (!dailyBuckets.has(dayKey) && dailyBuckets.size < 14) {
          dailyBuckets.add(dayKey);
          keep.add(entry.folder);
        }
        if (!weeklyBuckets.has(weekKey) && weeklyBuckets.size < 8) {
          weeklyBuckets.add(weekKey);
          keep.add(entry.folder);
        }
        if (!monthlyBuckets.has(monthKey) && monthlyBuckets.size < 12) {
          monthlyBuckets.add(monthKey);
          keep.add(entry.folder);
        }
      }

      // Fill remaining slots up to maxCount with newest snapshots
      for (const entry of entries) {
        if (keep.size >= maxCount) break;
        keep.add(entry.folder);
      }

      // If keep set grew beyond maxCount due to safety + GFS overlap, cap non-safety items
      if (keep.size > maxCount) {
        const nonSafety = entries.filter((e) => keep.has(e.folder) && !SAFETY_REASONS.has(e.reason));
        while (keep.size > maxCount && nonSafety.length > 0) {
          const oldest = nonSafety.pop();
          if (oldest) keep.delete(oldest.folder);
        }
      }

      for (const entry of entries) {
        if (!keep.has(entry.folder)) {
          await rm(join(backupPath, entry.folder), { recursive: true, force: true });
        }
      }
    } catch (error) {
      console.error('[vault] Rotation failed:', error);
    }
  }

  /**
   * Restore a verified snapshot back into live storage (creating a pre-restore safety snapshot first).
   */
  async restoreSnapshot(
    snapshotId: string,
    passphrase?: string,
    options?: { skipSafetySnapshot?: boolean; overrideVaultPath?: string }
  ): Promise<VaultRestoreResultDto> {
    const vaultPath = options?.overrideVaultPath ?? this.getBackupPath();
    const snapshotDir = join(vaultPath, snapshotId);

    if (!existsSync(snapshotDir)) {
      return {
        success: false,
        error: 'Snapshot not found',
        errorCode: 'NOT_FOUND',
      };
    }

    const verify = await this.verifySnapshotDir(snapshotDir, snapshotId);
    if (!verify.valid) {
      return {
        success: false,
        error: `Snapshot integrity check failed: ${verify.errors.join('; ')}`,
        errorCode: 'INTEGRITY_FAILED',
      };
    }

    const manifestRes = await safeReadJsonFile<VaultManifestDto>(join(snapshotDir, 'manifest.json'));
    if (!manifestRes.success) {
      return {
        success: false,
        error: 'Failed to read manifest.json',
        errorCode: 'INTEGRITY_FAILED',
      };
    }
    const manifest = manifestRes.data;

    let restoredDb: DatabaseDto;
    let restoredOffers: DocumentDto[] = [];
    let restoredInvoices: DocumentDto[] = [];

    if (manifest.encrypted) {
      const secret = passphrase ?? this.sessionPassphrase;
      if (!secret || !manifest.encryption) {
        return {
          success: false,
          error: 'Passphrase required to restore encrypted snapshot',
          errorCode: 'INVALID_PASSPHRASE',
        };
      }
      try {
        const ciphertext = await readFile(join(snapshotDir, 'vault.enc'));
        const plainBuf = decryptVaultPayload(ciphertext, manifest.encryption, secret);
        const bundle = JSON.parse(plainBuf.toString('utf-8')) as Partial<EncryptedVaultBundle>;
        if (!bundle.database) {
          return {
            success: false,
            error: 'Encrypted bundle missing database',
            errorCode: 'INTEGRITY_FAILED',
          };
        }
        restoredDb = bundle.database;
        restoredOffers = bundle.offers ?? [];
        restoredInvoices = bundle.invoices ?? [];
      } catch {
        return {
          success: false,
          error: 'Invalid passphrase or corrupted encrypted payload',
          errorCode: 'INVALID_PASSPHRASE',
        };
      }
    } else {
      const dbRes = await safeReadJsonFile<DatabaseDto>(join(snapshotDir, 'database.json'));
      if (!dbRes.success) {
        return {
          success: false,
          error: 'Snapshot database.json is unreadable',
          errorCode: 'INTEGRITY_FAILED',
        };
      }
      restoredDb = dbRes.data;

      for (const entry of manifest.files) {
        if (entry.path.startsWith('offers/') || entry.path.startsWith('invoices/')) {
          const docRes = await safeReadJsonFile<Partial<{ document: DocumentDto }>>(
            join(snapshotDir, entry.path)
          );
          if (docRes.success && docRes.data.document) {
            if (docRes.data.document.documentType === 'offer') {
              restoredOffers.push(docRes.data.document);
            } else {
              restoredInvoices.push(docRes.data.document);
            }
          }
        }
      }
    }

    try {
      assertCompatibleDatabaseVersion(restoredDb.version);
    } catch (err) {
      return {
        success: false,
        error: err instanceof Error ? err.message : 'Incompatible database version',
        errorCode: 'RESTORE_FAILED',
      };
    }

    // Create a safety snapshot before overwriting live data (unless live DB is already unusable/corrupt)
    let safetySnapshotId: string | undefined;
    if (!options?.skipSafetySnapshot) {
      if (passphrase && !this.sessionPassphrase) {
        this.unlockWithPassphrase(passphrase);
      }
      const safetyResult = await this.runBackup(true, 'pre-restore');
      if (safetyResult.success) {
        safetySnapshotId = safetyResult.timestamp;
      }
    }

    // Apply restored files atomically under storage lock
    try {
      await this.storage.withLock(async () => {
        const storagePath = this.storage.getStoragePath();
        const offersDir = join(storagePath, 'offers');
        const invoicesDir = join(storagePath, 'invoices');

        await rm(offersDir, { recursive: true, force: true });
        await rm(invoicesDir, { recursive: true, force: true });
        await mkdir(offersDir, { recursive: true });
        await mkdir(invoicesDir, { recursive: true });

        for (const doc of [...restoredOffers, ...restoredInvoices]) {
          const check = validateDocumentNumber(doc.documentNumber);
          if (!check.valid) continue;
          await this.storage.saveDocument(doc);
        }

        await writeJsonFile(join(storagePath, 'database.json'), restoredDb);
        if (!options?.skipSafetySnapshot) {
          await this.storage.reloadFromDisk();
        }
      });

      return {
        success: true,
        restoredSnapshotId: snapshotId,
        safetySnapshotId,
      };
    } catch (err) {
      return {
        success: false,
        error: err instanceof Error ? err.message : 'Restore failed',
        errorCode: 'RESTORE_FAILED',
      };
    }
  }

  /**
   * Attempt automatic recovery when live database.json is corrupt on startup.
   */
  async recoverCorruptDatabase(): Promise<boolean> {
    for (const candidateVault of this.getRecoverySearchPaths()) {
      if (!existsSync(candidateVault)) continue;
      const subdirs = await listSubdirectories(candidateVault);
      const candidates = subdirs.filter((d) => TIMESTAMP_FOLDER_RE.test(d)).sort().reverse();
      for (const id of candidates) {
        const res = await this.restoreSnapshot(id, this.sessionPassphrase ?? undefined, {
          skipSafetySnapshot: true,
          overrideVaultPath: candidateVault,
        });
        if (res.success) {
          console.warn(`[vault] Recovered corrupt database from verified snapshot: ${id}`);
          return true;
        }
      }
    }
    return false;
  }

  async checkAndRun(): Promise<void> {
    try {
      const backupPath = this.getBackupPath();
      const lastBackupFile = join(backupPath, '.last-backup.json');
      const result = await safeReadJsonFile<LastBackupState>(lastBackupFile);
      const lastTimestamp = result.success ? result.data.lastBackupTimestamp : 0;
      if (Date.now() - lastTimestamp > 86_400_000) {
        await this.runBackup(false, 'scheduled');
      }
    } catch (err) {
      console.error('[vault] checkAndRun failed:', err);
    }
  }

  start(): void {
    // Clean up any abandoned .staging directories from prior crashes
    try {
      const stagingDir = join(this.getBackupPath(), '.staging');
      if (existsSync(stagingDir)) {
        void rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
      }
    } catch {
      // Ignore pre-init errors
    }

    void this.checkAndRun();
    this.intervalHandle = setInterval(() => {
      void this.checkAndRun();
    }, 3_600_000);
    this.intervalHandle.unref();
  }

  stop(): void {
    if (this.intervalHandle) {
      clearInterval(this.intervalHandle);
      this.intervalHandle = null;
    }
  }

  async waitForIdle(timeoutMs = 15_000): Promise<void> {
    if (!this.activeBackupPromise) return;
    await Promise.race([
      this.activeBackupPromise.then(() => undefined, () => undefined),
      new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
    ]);
  }

  async listBackups(): Promise<Array<{ timestamp: string; path: string }>> {
    const backupPath = this.getBackupPath();
    try {
      const subdirs = await listSubdirectories(backupPath);
      return subdirs
        .filter((d) => TIMESTAMP_FOLDER_RE.test(d))
        .sort()
        .reverse()
        .map((d) => ({ timestamp: d, path: join(backupPath, d) }));
    } catch {
      return [];
    }
  }

  async listSnapshots(): Promise<VaultSnapshotSummaryDto[]> {
    const backupPath = this.getBackupPath();
    const backups = await this.listBackups();
    const summaries: VaultSnapshotSummaryDto[] = [];

    for (const b of backups) {
      const manifestRes = await safeReadJsonFile<VaultManifestDto>(
        join(b.path, 'manifest.json')
      );
      if (manifestRes.success) {
        const m = manifestRes.data;
        summaries.push({
          id: m.id,
          createdAt: m.createdAt,
          reason: m.reason,
          encrypted: m.encrypted,
          stats: m.stats,
          path: b.path,
        });
      } else {
        // Legacy snapshot folder without manifest.json
        summaries.push({
          id: b.timestamp,
          createdAt: b.timestamp,
          reason: 'manual',
          encrypted: false,
          stats: { customers: 0, products: 0, invoices: 0, offers: 0, totalBytes: 0 },
          path: join(backupPath, b.timestamp),
        });
      }
    }

    return summaries;
  }

  async getLastBackupTimestamp(): Promise<number | null> {
    const backupPath = this.getBackupPath();
    const lastBackupFile = join(backupPath, '.last-backup.json');
    const result = await safeReadJsonFile<LastBackupState>(lastBackupFile);
    return result.success ? result.data.lastBackupTimestamp : null;
  }

  async getStatus(): Promise<VaultStatusDto> {
    const db = this.storage.getDatabase();
    const settings = db.settings;
    const [snapshots, lastBackupTimestamp] = await Promise.all([
      this.listSnapshots(),
      this.getLastBackupTimestamp(),
    ]);

    const totalBytes = snapshots.reduce((sum, s) => sum + s.stats.totalBytes, 0);

    return {
      vaultPath: this.getBackupPath(),
      mirrorEnabled: Boolean(settings.vaultMirrorEnabled),
      mirrorPath: settings.vaultMirrorPath ?? null,
      mirrorWarning: this.lastMirrorWarning,
      encryptionEnabled: Boolean(settings.vaultEncryptionEnabled),
      encryptionUnlocked: this.isEncryptionUnlocked(),
      lastBackupTimestamp,
      snapshotCount: snapshots.length,
      totalBytes,
      snapshots,
      recoveryNotice: this.storage.getRecoveryNotice(),
    };
  }
}
