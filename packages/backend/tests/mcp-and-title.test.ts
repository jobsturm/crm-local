import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { createApp, initializeServices, type AppWithServices } from '../src/index.js';

describe('Linked Title & Local MCP Server', () => {
  let tempDir: string;
  let app: AppWithServices;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'crm-mcp-test-'));
    app = createApp(tempDir);
    await initializeServices(app);
  });

  afterEach(async () => {
    await app.mcpService.stop();
    app.backupService.stop();
    await rm(tempDir, { recursive: true, force: true });
  });

  it('links documentTitle to documentNumber by default when creating documents', async () => {
    const custRes = await request(app)
      .post('/api/customers')
      .send({ name: 'Jane Doe', email: 'jane@example.com' })
      .expect(201);

    const docRes = await request(app)
      .post('/api/documents')
      .send({
        documentType: 'invoice',
        customerId: custRes.body.customer.id,
        items: [{ description: 'Consulting', quantity: 2, unitPrice: 100 }],
      })
      .expect(201);

    const doc = docRes.body.document;
    expect(doc.documentTitle).toBe(`Invoice ${doc.documentNumber}`);

    // Disable linkTitleToDocumentNumber
    await request(app)
      .put('/api/settings')
      .send({ linkTitleToDocumentNumber: false })
      .expect(200);

    const docRes2 = await request(app)
      .post('/api/documents')
      .send({
        documentType: 'invoice',
        customerId: custRes.body.customer.id,
        items: [{ description: 'Consulting', quantity: 1, unitPrice: 100 }],
      })
      .expect(201);

    expect(docRes2.body.document.documentTitle).toBe('Invoice');
  });

  it('handles MCP JSON-RPC initialize, tools/list, and CRUD on customers and draft documents', async () => {
    const init = await app.mcpService.handleJsonRpc({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {},
    });
    expect(init?.result).toMatchObject({
      serverInfo: { name: 'simpel-crm' },
    });

    const listTools = await app.mcpService.handleJsonRpc({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/list',
    });
    const tools = (listTools?.result as { tools: Array<{ name: string }> }).tools;
    expect(tools.map((t) => t.name)).toContain('create_draft_document');
    expect(tools.map((t) => t.name)).toContain('list_customers');

    // Create customer via MCP
    const createCust = await app.mcpService.handleJsonRpc({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'create_customer',
        arguments: { name: 'Acme Contact', email: 'contact@acme.test', company: 'Acme BV' },
      },
    });
    const custPayload = JSON.parse(
      (createCust?.result as { content: Array<{ text: string }> }).content[0].text
    );
    expect(custPayload.customer.company).toBe('Acme BV');

    // Create draft document via MCP
    const createDoc = await app.mcpService.handleJsonRpc({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'create_draft_document',
        arguments: {
          documentType: 'offer',
          customerId: custPayload.customer.id,
          items: [{ description: 'Website', quantity: 1, unitPrice: 1500 }],
        },
      },
    });
    const docPayload = JSON.parse(
      (createDoc?.result as { content: Array<{ text: string }> }).content[0].text
    );
    expect(docPayload.document.status).toBe('draft');
    expect(docPayload.document.documentTitle).toBe(`Quote ${docPayload.document.documentNumber}`);

    // Update draft document via MCP
    const updateDoc = await app.mcpService.handleJsonRpc({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: {
        name: 'update_draft_document',
        arguments: {
          id: docPayload.document.id,
          notesText: 'Updated via MCP',
        },
      },
    });
    const updatedPayload = JSON.parse(
      (updateDoc?.result as { content: Array<{ text: string }> }).content[0].text
    );
    expect(updatedPayload.document.notesText).toBe('Updated via MCP');
  });

  it('starts local MCP HTTP server with Bearer token auth when enabled in settings', async () => {
    const port = 34000 + Math.floor(Math.random() * 10000);
    await request(app)
      .put('/api/settings')
      .send({ mcpEnabled: true, mcpPort: port })
      .expect(200);

    const statusRes = await request(app).get('/api/mcp/status').expect(200);
    expect(statusRes.body.enabled).toBe(true);
    expect(statusRes.body.running).toBe(true);
    expect(statusRes.body.port).toBe(port);
    expect(statusRes.body.token).toBeTruthy();

    // Unauthorized request must fail with 401
    const unauth = await fetch(statusRes.body.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    });
    expect(unauth.status).toBe(401);

    // Authorized request must succeed
    const auth = await fetch(statusRes.body.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${statusRes.body.token}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    });
    expect(auth.status).toBe(200);
    const json = (await auth.json()) as { result: unknown };
    expect(json.result).toEqual({});
  });
});
