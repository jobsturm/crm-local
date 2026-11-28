import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { Express } from 'express';
import { createApp, initializeServices } from '../src/index.js';
import type { StorageService } from '../src/services/storage.service.js';

let app: Express;
let testDataPath: string;
let storageService: StorageService;
let customerId: string;

describe('Stability & Data Integrity Fixes', () => {
  beforeAll(async () => {
    testDataPath = join(tmpdir(), `crm-stability-test-${Date.now()}`);
    await mkdir(testDataPath, { recursive: true });
    const created = createApp(testDataPath);
    app = created;
    storageService = created.storageService;
    await storageService.initialize();

    const cust = await request(app)
      .post('/api/customers')
      .send({ name: 'Acme BV', email: 'acme@example.nl' });
    customerId = cust.body.customer.id as string;
  });

  afterAll(async () => {
    await rm(testDataPath, { recursive: true, force: true });
  });

  it('PUT /api/business attaches bankDetails when previously undefined', async () => {
    await request(app)
      .put('/api/business')
      .send({ name: 'My Business', phone: '0612345678', email: 'hi@biz.nl' });

    const res = await request(app)
      .put('/api/business')
      .send({
        bankDetails: {
          bankName: 'ING',
          accountHolder: 'My Business',
          iban: 'NL91ABNA0417164300',
          bic: 'ABNANL2A',
        },
      });

    expect(res.status).toBe(200);
    expect(res.body.business.bankDetails.iban).toBe('NL91ABNA0417164300');
  });

  it('PUT /api/settings returns real storagePath (not empty string)', async () => {
    const res = await request(app).put('/api/settings').send({ defaultTaxRate: 21 });
    expect(res.status).toBe(200);
    expect(res.body.settings.storagePath).toBe(testDataPath);
  });

  it('rejects path traversal and invalid documentNumber values', async () => {
    const bad = await request(app)
      .post('/api/documents')
      .send({
        documentType: 'offer',
        customerId,
        documentNumber: '../../database',
        items: [{ description: 'Work', quantity: 1, unitPrice: 100 }],
      });
    expect(bad.status).toBe(400);

    const slashBad = await request(app)
      .post('/api/documents')
      .send({
        documentType: 'offer',
        customerId,
        documentNumber: '2026/001',
        items: [{ description: 'Work', quantity: 1, unitPrice: 100 }],
      });
    expect(slashBad.status).toBe(400);
  });

  it('rejects duplicate document numbers with 409 Conflict', async () => {
    const first = await request(app)
      .post('/api/documents')
      .send({
        documentType: 'offer',
        customerId,
        documentNumber: 'OFF-CUSTOM-1',
        items: [{ description: 'Item', quantity: 1, unitPrice: 50 }],
      });
    expect(first.status).toBe(201);

    const dup = await request(app)
      .post('/api/documents')
      .send({
        documentType: 'offer',
        customerId,
        documentNumber: 'OFF-CUSTOM-1',
        items: [{ description: 'Item', quantity: 1, unitPrice: 50 }],
      });
    expect(dup.status).toBe(409);
  });

  it('concurrent POST /api/documents generates unique sequential numbers with zero overwrites', async () => {
    const requests = Array.from({ length: 5 }, (_, idx) =>
      request(app)
        .post('/api/documents')
        .send({
          documentType: 'invoice',
          customerId,
          items: [{ description: `Batch ${idx}`, quantity: 1, unitPrice: 100 }],
        })
    );
    const responses = await Promise.all(requests);
    expect(responses.every((r) => r.status === 201)).toBe(true);
    const numbers = responses.map((r) => r.body.document.documentNumber as string);
    expect(new Set(numbers).size).toBe(5);
  });

  it('PUT /api/documents/:id recalculates tax when only taxRate changes and supports paymentTermDays=0', async () => {
    const createRes = await request(app)
      .post('/api/documents')
      .send({
        documentType: 'invoice',
        customerId,
        taxRate: 21,
        paymentTermDays: 14,
        items: [{ description: 'Service', quantity: 1, unitPrice: 1000 }],
      });
    const doc = createRes.body.document;

    const updateRes = await request(app)
      .put(`/api/documents/${doc.id}`)
      .send({ taxRate: 9, paymentTermDays: 0 });
    expect(updateRes.status).toBe(200);
    expect(updateRes.body.document.taxRate).toBe(9);
    expect(updateRes.body.document.taxAmount).toBe(90);
    expect(updateRes.body.document.total).toBe(1090);
    expect(updateRes.body.document.paymentTermDays).toBe(0);
    expect(updateRes.body.document.dueDate).toBe(updateRes.body.document.createdAt);
  });

  it('enforces finalized invoice immutability and prevents duplicate offer conversion', async () => {
    const offerRes = await request(app)
      .post('/api/documents')
      .send({
        documentType: 'offer',
        customerId,
        items: [{ description: 'Project', quantity: 1, unitPrice: 500 }],
      });
    const offerId = offerRes.body.document.id as string;

    const conv1 = await request(app)
      .post('/api/documents/convert-to-invoice')
      .send({ offerId });
    expect(conv1.status).toBe(201);
    const invoiceId = conv1.body.document.id as string;

    const conv2 = await request(app)
      .post('/api/documents/convert-to-invoice')
      .send({ offerId });
    expect(conv2.status).toBe(409);

    // Mark invoice as sent -> cannot alter items or delete it
    await request(app).put(`/api/documents/${invoiceId}`).send({ status: 'sent' });
    const editSent = await request(app)
      .put(`/api/documents/${invoiceId}`)
      .send({ items: [{ description: 'Hacked', quantity: 1, unitPrice: 1 }] });
    expect(editSent.status).toBe(400);

    const delSent = await request(app).delete(`/api/documents/${invoiceId}`);
    expect(delSent.status).toBe(400);
  });

  it('GET /api/financial/overview includes invoices created at 23:30 on last day of quarter', async () => {
    const resInv = await request(app)
      .post('/api/documents')
      .send({
        documentType: 'invoice',
        customerId,
        taxRate: 21,
        items: [{ description: 'Q1 Edge', quantity: 1, unitPrice: 1000 }],
      });
    const inv = resInv.body.document;
    // Mark as paid and rewrite createdAt to March 31 23:30 local time
    await request(app).put(`/api/documents/${inv.id}`).send({ status: 'paid' });
    const loaded = await storageService.loadDocument('invoice', inv.id as string);
    if (loaded) {
      const q1End = new Date(2026, 2, 31, 23, 30, 0, 0).toISOString();
      await storageService.deleteDocument(loaded);
      loaded.createdAt = q1End;
      await storageService.saveDocument(loaded);
    }

    const overview = await request(app).get('/api/financial/overview?year=2026&preset=Q1');
    expect(overview.status).toBe(200);
    expect(overview.body.overview.quarterSummary.totalRevenue).toBeGreaterThanOrEqual(1000);
  });

  it('POST /api/settings/reset creates a pre-reset safety snapshot and truly clears EMPTY_DATABASE references', async () => {
    const resetRes = await request(app)
      .post('/api/settings/reset')
      .send({ confirmationText: 'I want to reset' });
    expect(resetRes.status).toBe(200);
    expect(resetRes.body.success).toBe(true);

    const custRes = await request(app).get('/api/customers');
    expect(custRes.body.customers).toEqual([]);

    const vaultStatus = await request(app).get('/api/vault/status');
    expect(
      vaultStatus.body.snapshots.some((s: { reason: string }) => s.reason === 'pre-reset')
    ).toBe(true);
  });

  it('auto-recovers corrupt database.json from verified Vault snapshot on startup', async () => {
    const recoveryDir = join(tmpdir(), `crm-recovery-test-${Date.now()}`);
    await mkdir(recoveryDir, { recursive: true });
    try {
      const firstApp = createApp(recoveryDir);
      await initializeServices(firstApp);
      await request(firstApp)
        .post('/api/customers')
        .send({ name: 'Recoverable BV', email: 'recover@test.nl' });
      await firstApp.backupService.runBackup(true, 'manual');
      firstApp.backupService.stop();

      // Corrupt database.json on disk
      await writeFile(join(recoveryDir, 'database.json'), '{corrupted json!!!', 'utf-8');

      // Re-initialize new instance -> should auto-recover from Vault
      const secondApp = createApp(recoveryDir);
      await initializeServices(secondApp);
      secondApp.backupService.stop();

      const custs = await request(secondApp).get('/api/customers');
      expect(custs.status).toBe(200);
      expect(custs.body.customers).toHaveLength(1);
      expect(custs.body.customers[0].name).toBe('Recoverable BV');

      const status = await request(secondApp).get('/api/vault/status');
      expect(status.body.recoveryNotice).toBeTruthy();
      expect(existsSync(join(recoveryDir, 'database.json'))).toBe(true);
    } finally {
      await rm(recoveryDir, { recursive: true, force: true });
    }
  });
});
