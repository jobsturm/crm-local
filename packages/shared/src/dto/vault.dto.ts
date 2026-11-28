/**
 * Data Vault & Backup DTOs - Shared between Frontend and Backend
 */

/** Reason a Vault snapshot was created */
export type VaultSnapshotReason =
  | 'scheduled'
  | 'manual'
  | 'pre-reset'
  | 'pre-migration'
  | 'pre-restore'
  | 'pre-update';

/** Single file entry recorded in a Vault manifest */
export interface VaultFileEntryDto {
  /** Relative POSIX path inside snapshot folder */
  path: string;
  /** Hex-encoded SHA-256 hash of file contents */
  sha256: string;
  /** File size in bytes */
  size: number;
}

/** Encryption metadata for encrypted snapshots */
export interface VaultEncryptionMetadataDto {
  algorithm: 'aes-256-gcm';
  kdf: 'scrypt';
  salt: string;
  iv: string;
  authTag: string;
}

/** Snapshot entity counts and size */
export interface VaultSnapshotStatsDto {
  customers: number;
  products: number;
  invoices: number;
  offers: number;
  totalBytes: number;
}

/** Tamper-evident snapshot manifest stored as manifest.json */
export interface VaultManifestDto {
  schemaVersion: 1;
  id: string;
  createdAt: string;
  appVersion: string;
  databaseVersion: string;
  reason: VaultSnapshotReason;
  encrypted: boolean;
  encryption?: VaultEncryptionMetadataDto;
  stats: VaultSnapshotStatsDto;
  files: VaultFileEntryDto[];
  manifestHash: string;
}

/** Summary of a snapshot for UI display */
export interface VaultSnapshotSummaryDto {
  id: string;
  createdAt: string;
  reason: VaultSnapshotReason;
  encrypted: boolean;
  stats: VaultSnapshotStatsDto;
  path: string;
  mirrored?: boolean;
}

/** Integrity verification result for a single snapshot */
export interface VaultVerifyResultDto {
  snapshotId: string;
  valid: boolean;
  checkedFiles: number;
  errors: string[];
}

/** Full Vault status returned by GET /api/vault/status */
export interface VaultStatusDto {
  vaultPath: string;
  mirrorEnabled: boolean;
  mirrorPath: string | null;
  mirrorWarning: string | null;
  encryptionEnabled: boolean;
  encryptionUnlocked: boolean;
  lastBackupTimestamp: number | null;
  snapshotCount: number;
  totalBytes: number;
  snapshots: VaultSnapshotSummaryDto[];
  recoveryNotice: string | null;
}

/** Result of creating a snapshot */
export interface VaultRunResultDto {
  success: boolean;
  snapshot?: VaultSnapshotSummaryDto;
  path?: string;
  timestamp?: string;
  mirrorWarning?: string;
  error?: string;
}

/** Error codes for Vault restore */
export type VaultRestoreErrorCode =
  | 'INVALID_PASSPHRASE'
  | 'INTEGRITY_FAILED'
  | 'NOT_FOUND'
  | 'RESTORE_FAILED';

/** Result of restoring a Vault snapshot */
export interface VaultRestoreResultDto {
  success: boolean;
  restoredSnapshotId?: string;
  safetySnapshotId?: string;
  error?: string;
  errorCode?: VaultRestoreErrorCode;
}

/** Result of backup endpoint (legacy-compatible) */
export interface BackupResultDto {
  success: boolean;
  path?: string;
  timestamp?: string;
  error?: string;
}

/** Backup info returned by GET /api/backup */
export interface BackupInfoDto {
  backups: Array<{ timestamp: string; path: string }>;
  lastBackupTimestamp: number | null;
  backupPath: string;
}
