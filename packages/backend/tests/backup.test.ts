import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { mkdir, rm, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { Express } from 'express';
import type { StorageService } from '../src/services/storage.service.js';
import type { BackupService } from '../src/services/backup.service.js';

let app: Express;
let testDataPath: string;
let storageService: StorageService;
let backupService: BackupService;
let customerId: string;

describe('Backup & Data Vault System', () => {
  beforeAll(async () => {
    testDataPath = join(tmpdir(), `crm-backup-test-${Date.now()}`);
    await mkdir(testDataPath, { recursive: true });
    const { createApp } = await import('../src/index.js');
    app = createApp(testDataPath);
    storageService = (app as Express & { storageService: StorageService }).storageService;
    backupService = (app as Express & { backupService: BackupService }).backupService;
    await storageService.initialize();

    const custRes = await request(app)
      .post('/api/customers')
      .send({ name: 'Test BV', email: 'test@test.nl' });
    customerId = custRes.body.customer.id as string;

    await request(app)
      .post('/api/products')
      .send({ description: 'Consulting Day', defaultPrice: 1200 });

    await request(app)
      .post('/api/documents')
      .send({
        documentType: 'invoice',
        customerId,
        taxRate: 21,
        items: [{ description: 'Consulting', quantity: 2, unitPrice: 1200 }],
      });
  });

  afterAll(async () => {
    await rm(testDataPath, { recursive: true, force: true });
  });

  it('POST /api/backup creates snapshot folder with manifest.json, database.json, and 5 CSVs', async () => {
    const res = await request(app).post('/api/backup');
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    const backupFolder = res.body.path as string;
    expect(existsSync(join(backupFolder, 'manifest.json'))).toBe(true);
    expect(existsSync(join(backupFolder, 'database.json'))).toBe(true);
    expect(existsSync(join(backupFolder, 'customers.csv'))).toBe(true);
    expect(existsSync(join(backupFolder, 'products.csv'))).toBe(true);
    expect(existsSync(join(backupFolder, 'invoices.csv'))).toBe(true);
    expect(existsSync(join(backupFolder, 'offers.csv'))).toBe(true);
    expect(existsSync(join(backupFolder, 'document-items.csv'))).toBe(true);
  });

  it('exports exact Euro decimal amounts in CSVs (no 100x division)', async () => {
    const res = await request(app).post('/api/backup');
    const folder = res.body.path as string;

    const custCsv = await readFile(join(folder, 'customers.csv'), 'utf-8');
    expect(custCsv.charCodeAt(0)).toBe(0xfeff);
    expect(custCsv).toContain('id,name,email');

    const prodCsv = await readFile(join(folder, 'products.csv'), 'utf-8');
    expect(prodCsv).toContain('1200.00');

    const invCsv = await readFile(join(folder, 'invoices.csv'), 'utf-8');
    expect(invCsv).toContain('2400.00');
    expect(invCsv).toContain('504.00');
    expect(invCsv).toContain('2904.00');
  });

  it('verifies SHA-256 snapshot integrity and detects tampering', async () => {
    const snapRes = await request(app).post('/api/vault/snapshot').send({ reason: 'manual' });
    expect(snapRes.status).toBe(200);
    const snapshotId = snapRes.body.timestamp as string;
    const snapPath = snapRes.body.path as string;

    const verifyOk = await request(app).post('/api/vault/verify').send({ snapshotId });
    expect(verifyOk.status).toBe(200);
    expect(verifyOk.body.results[0].valid).toBe(true);

    // Tamper with products.csv
    await writeFile(join(snapPath, 'products.csv'), 'tampered', 'utf-8');
    const verifyBad = await request(app).post('/api/vault/verify').send({ snapshotId });
    expect(verifyBad.status).toBe(200);
    expect(verifyBad.body.results[0].valid).toBe(false);
    expect(verifyBad.body.results[0].errors.length).toBeGreaterThan(0);

    // Remove tampered snapshot so later verifyAll stays clean
    await rm(snapPath, { recursive: true, force: true });
  });

  it('supports encrypted snapshots, wrong-passphrase rejection, and verified restore', async () => {
    const enableRes = await request(app)
      .post('/api/vault/encryption/enable')
      .send({ passphrase: 'CorrectHorseBattery99' });
    expect(enableRes.status).toBe(200);
    expect(enableRes.body.ok).toBe(true);

    const encSnap = await request(app).post('/api/vault/snapshot').send({ reason: 'manual' });
    expect(encSnap.status).toBe(200);
    const encId = encSnap.body.timestamp as string;
    const encFolder = encSnap.body.path as string;

    // Ensure no plaintext files exist in encrypted snapshot
    expect(existsSync(join(encFolder, 'vault.enc'))).toBe(true);
    expect(existsSync(join(encFolder, 'database.json'))).toBe(false);
    expect(existsSync(join(encFolder, 'customers.csv'))).toBe(false);

    // Clear session key & verify wrong passphrase fails
    backupService.setSessionPassphrase(null);
    const badRestore = await request(app)
      .post('/api/vault/restore')
      .send({ snapshotId: encId, passphrase: 'wrong-password' });
    expect(badRestore.status).toBe(401);
    expect(badRestore.body.errorCode).toBe('INVALID_PASSPHRASE');

    // Add a customer after snapshot, then restore with right passphrase -> customer disappears
    const extraRes = await request(app)
      .post('/api/customers')
      .send({ name: 'After Snapshot BV', email: 'after@test.nl' });
    expect(extraRes.status).toBe(201);

    const goodRestore = await request(app)
      .post('/api/vault/restore')
      .send({ snapshotId: encId, passphrase: 'CorrectHorseBattery99' });
    expect(goodRestore.status).toBe(200);
    expect(goodRestore.body.success).toBe(true);
    expect(goodRestore.body.safetySnapshotId).toBeDefined();

    const listRes = await request(app).get('/api/customers');
    expect(listRes.body.customers).toHaveLength(1);
    expect(listRes.body.customers[0].name).toBe('Test BV');

    // Disable encryption cleanly for remaining tests
    const disableRes = await request(app)
      .post('/api/vault/encryption/disable')
      .send({ passphrase: 'CorrectHorseBattery99' });
    expect(disableRes.status).toBe(200);
  });

  it('syncs snapshots to a secondary mirror directory', async () => {
    const mirrorPath = join(tmpdir(), `crm-vault-mirror-${Date.now()}`);
    await mkdir(mirrorPath, { recursive: true });
    try {
      const valRes = await request(app)
        .post('/api/vault/validate-mirror-path')
        .send({ path: mirrorPath });
      expect(valRes.status).toBe(200);
      expect(valRes.body.ok).toBe(true);

      await request(app)
        .put('/api/settings')
        .send({ vaultMirrorEnabled: true, vaultMirrorPath: mirrorPath });

      const snapRes = await request(app).post('/api/vault/snapshot').send({ reason: 'manual' });
      expect(snapRes.status).toBe(200);
      expect(snapRes.body.snapshot.mirrored).toBe(true);
      expect(existsSync(join(mirrorPath, snapRes.body.timestamp as string, 'manifest.json'))).toBe(true);

      await request(app).put('/api/settings').send({ vaultMirrorEnabled: false });
    } finally {
      await rm(mirrorPath, { recursive: true, force: true });
    }
  });

  it('GET /api/backup returns list of backups', async () => {
    const res = await request(app).get('/api/backup');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.backups)).toBe(true);
    expect(res.body.backups.length).toBeGreaterThan(0);
    expect(res.body.lastBackupTimestamp).toBeTypeOf('number');
  });

  it('rotation keeps at most 30 snapshots', async () => {
    for (let i = 0; i < 31; i++) {
      await backupService.runBackup(true);
      await new Promise((r) => setTimeout(r, 5));
    }
    const backups = await backupService.listBackups();
    expect(backups.length).toBeLessThanOrEqual(30);
  });

  it('checkAndRun skips backup when last backup was recent', async () => {
    const backupPath = backupService.getBackupPath();
    await writeFile(
      join(backupPath, '.last-backup.json'),
      JSON.stringify({ lastBackupTimestamp: Date.now(), lastBackupFolder: 'recent' }),
    );
    const countBefore = (await backupService.listBackups()).length;
    await backupService.checkAndRun();
    const countAfter = (await backupService.listBackups()).length;
    expect(countAfter).toBe(countBefore);
  });

  it('checkAndRun creates backup when last backup was >24h ago', async () => {
    const backupPath = backupService.getBackupPath();
    await writeFile(
      join(backupPath, '.last-backup.json'),
      JSON.stringify({ lastBackupTimestamp: Date.now() - 90_000_000, lastBackupFolder: 'old' }),
    );
    const backupsBefore = await backupService.listBackups();
    const newestBefore = backupsBefore[0]?.timestamp ?? '';
    await backupService.checkAndRun();
    const backupsAfter = await backupService.listBackups();
    const newestAfter = backupsAfter[0]?.timestamp ?? '';
    expect(newestAfter).not.toBe(newestBefore);
  });

  it('POST /api/backup/validate-path rejects exact storagePath and subdirectory of storagePath', async () => {
    const exactRes = await request(app)
      .post('/api/backup/validate-path')
      .send({ path: testDataPath });
    expect(exactRes.status).toBe(200);
    expect(exactRes.body.ok).toBe(false);
    expect(exactRes.body.error).toBe('inside-storage');

    const subPath = join(testDataPath, 'subdir');
    const subRes = await request(app)
      .post('/api/backup/validate-path')
      .send({ path: subPath });
    expect(subRes.status).toBe(200);
    expect(subRes.body.ok).toBe(false);
    expect(subRes.body.error).toBe('inside-storage');
  });

  it('POST /api/backup/validate-path accepts valid external path without creating it', async () => {
    const externalPath = join(tmpdir(), `crm-backup-external-${Date.now()}`);
    const res = await request(app).post('/api/backup/validate-path').send({ path: externalPath });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(existsSync(externalPath)).toBe(false);
  });

  it('PUT /api/settings persists backup settings', async () => {
    const customDir = join(tmpdir(), `crm-custom-vault-${Date.now()}`);
    await mkdir(customDir, { recursive: true });
    try {
      const putRes = await request(app)
        .put('/api/settings')
        .send({ backupEnabled: false, useCustomBackupPath: true, customBackupPath: customDir })
        .set('Content-Type', 'application/json');
      expect(putRes.status).toBe(200);

      const res = await request(app).get('/api/settings');
      expect(res.status).toBe(200);
      expect(res.body.settings.backupEnabled).toBe(false);
      expect(res.body.settings.useCustomBackupPath).toBe(true);
      expect(res.body.settings.customBackupPath).toBe(customDir);
    } finally {
      await rm(customDir, { recursive: true, force: true });
    }
  });

  it('concurrent runBackup calls: one succeeds, one returns in-progress', async () => {
    await request(app).put('/api/settings').send({ backupEnabled: true, useCustomBackupPath: false });
    const [r1, r2] = await Promise.all([
      backupService.runBackup(true),
      backupService.runBackup(true),
    ]);
    const results = [r1, r2];
    expect(results.some((r) => r.success)).toBe(true);
    expect(results.some((r) => r.error === 'in-progress')).toBe(true);
  });
});
