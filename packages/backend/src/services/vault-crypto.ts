/**
 * Data Vault Cryptography & Hashing Utilities
 *
 * Uses Node.js built-in crypto & zlib:
 * - SHA-256 file & manifest integrity hashes
 * - scrypt key derivation + AES-256-GCM authenticated encryption
 */

import {
  createHash,
  createCipheriv,
  createDecipheriv,
  randomBytes,
  scryptSync,
} from 'node:crypto';
import { createReadStream } from 'node:fs';
import { gzipSync, gunzipSync } from 'node:zlib';
import type { VaultEncryptionMetadataDto, VaultFileEntryDto } from '@crm-local/shared';

const SENTINEL_PLAINTEXT = 'SIMPEL_CRM_VAULT_PASSPHRASE_CHECK_V1';

export function sha256Buffer(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

export async function sha256File(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

export interface ManifestHashInput {
  schemaVersion: number;
  id: string;
  createdAt: string;
  appVersion: string;
  databaseVersion: string;
  reason: string;
  encrypted: boolean;
  files: VaultFileEntryDto[];
}

export function computeManifestHash(input: ManifestHashInput): string {
  const sortedFiles = [...input.files].sort((a, b) => a.path.localeCompare(b.path));
  const canonical = JSON.stringify({
    schemaVersion: input.schemaVersion,
    id: input.id,
    createdAt: input.createdAt,
    appVersion: input.appVersion,
    databaseVersion: input.databaseVersion,
    reason: input.reason,
    encrypted: input.encrypted,
    files: sortedFiles.map((f) => ({ path: f.path, sha256: f.sha256, size: f.size })),
  });
  return createHash('sha256').update(canonical, 'utf-8').digest('hex');
}

export function deriveVaultKey(passphrase: string, saltHex: string): Buffer {
  return scryptSync(passphrase, Buffer.from(saltHex, 'hex'), 32, {
    N: 16384,
    r: 8,
    p: 1,
  });
}

export function createPassphraseCheck(passphrase: string): { salt: string; check: string } {
  const salt = randomBytes(16).toString('hex');
  const key = deriveVaultKey(passphrase, salt);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(SENTINEL_PLAINTEXT, 'utf-8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  const payload = `${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
  return { salt, check: payload };
}

export function verifyPassphraseCheck(passphrase: string, salt: string, check: string): boolean {
  try {
    const parts = check.split(':');
    if (parts.length !== 3) return false;
    const [ivHex, tagHex, dataHex] = parts;
    if (!ivHex || !tagHex || !dataHex) return false;
    const key = deriveVaultKey(passphrase, salt);
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataHex, 'hex')),
      decipher.final(),
    ]).toString('utf-8');
    return decrypted === SENTINEL_PLAINTEXT;
  } catch {
    return false;
  }
}

export function encryptVaultPayload(
  rawJsonBuffer: Buffer,
  passphrase: string
): { ciphertext: Buffer; metadata: VaultEncryptionMetadataDto } {
  const compressed = gzipSync(rawJsonBuffer);
  const salt = randomBytes(16).toString('hex');
  const key = deriveVaultKey(passphrase, salt);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(compressed), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return {
    ciphertext,
    metadata: {
      algorithm: 'aes-256-gcm',
      kdf: 'scrypt',
      salt,
      iv: iv.toString('hex'),
      authTag: authTag.toString('hex'),
    },
  };
}

export function decryptVaultPayload(
  ciphertext: Buffer,
  metadata: VaultEncryptionMetadataDto,
  passphrase: string
): Buffer {
  const alg = metadata.algorithm as string;
  const kdf = metadata.kdf as string;
  if (alg !== 'aes-256-gcm' || kdf !== 'scrypt') {
    throw new Error('Unsupported encryption format');
  }
  const key = deriveVaultKey(passphrase, metadata.salt);
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(metadata.iv, 'hex'));
  decipher.setAuthTag(Buffer.from(metadata.authTag, 'hex'));
  const compressed = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return gunzipSync(compressed);
}
