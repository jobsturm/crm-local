/**
 * Built-in Local MCP (Model Context Protocol) Server
 *
 * Runs a lightweight, zero-dependency Streamable HTTP MCP server on 127.0.0.1
 * so local AI clients (Claude Desktop, Cursor, Antigravity, etc.) can read CRM
 * data and manage customers, products, and draft documents safely.
 *
 * Security:
 * - Binds strictly to 127.0.0.1
 * - Validates Host header against DNS rebinding
 * - Requires a per-installation random Bearer token (Authorization: Bearer <token>)
 * - Never exposes destructive (delete) or finalizing (send/pay) document operations
 */

import express, { type Express, type Request, type Response } from 'express';
import type { Server } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { v4 as uuidv4 } from 'uuid';
import type { StorageService } from './storage.service.js';
import type {
  CustomerDto,
  DocumentDto,
  DocumentItemDto,
  DocumentStatus,
  DocumentType,
  McpStatusDto,
  ProductDto,
  SettingsDto,
  StatusLogEntryDto,
} from '@crm-local/shared';
import { calculateTax, roundCurrency } from '@crm-local/shared';
import { formatDocumentNumber, buildDocumentNumberVariables } from '@crm-local/shared/utils';
import {
  assertCustomerCreatePayload,
  assertCustomerUpdatePayload,
  assertDocumentItems,
  assertProductCreatePayload,
  assertProductUpdatePayload,
  assertSafeDocumentNumber,
  assertValidDocumentType,
  isFiniteNumber,
} from '../utils/validation.js';

const DEFAULT_MCP_PORT = 3457;
const MCP_PROTOCOL_VERSION = '2025-03-26';

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

interface JsonRpcError {
  code: number;
  message: string;
  data?: unknown;
}

interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

const MCP_TOOLS: McpToolDefinition[] = [
  {
    name: 'get_business_info',
    description: 'Get the business profile (company name, address, KvK, VAT ID, IBAN, contact info).',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'get_dashboard_summary',
    description: 'Get high-level CRM summary metrics: customer count, document counts, revenue totals, and overdue invoices.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'list_customers',
    description: 'List all customers, optionally filtered by a search query matching name, company, or email.',
    inputSchema: {
      type: 'object',
      properties: {
        search: { type: 'string', description: 'Optional case-insensitive search query' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_customer',
    description: 'Get a single customer by ID along with their documents.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Customer ID' },
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'create_customer',
    description: 'Create a new customer in the CRM.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Contact name (required)' },
        email: { type: 'string', description: 'Email address (required)' },
        phone: { type: 'string', description: 'Phone number' },
        company: { type: 'string', description: 'Company name' },
        notes: { type: 'string', description: 'Internal notes' },
        address: {
          type: 'object',
          properties: {
            street: { type: 'string' },
            postalCode: { type: 'string' },
            city: { type: 'string' },
            state: { type: 'string' },
            country: { type: 'string' },
          },
        },
      },
      required: ['name', 'email'],
      additionalProperties: false,
    },
  },
  {
    name: 'update_customer',
    description: 'Update an existing customer by ID.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Customer ID (required)' },
        name: { type: 'string' },
        email: { type: 'string' },
        phone: { type: 'string' },
        company: { type: 'string' },
        notes: { type: 'string' },
        address: {
          type: 'object',
          properties: {
            street: { type: 'string' },
            postalCode: { type: 'string' },
            city: { type: 'string' },
            state: { type: 'string' },
            country: { type: 'string' },
          },
        },
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_products',
    description: 'List catalog products/services, optionally filtered by a search query.',
    inputSchema: {
      type: 'object',
      properties: {
        search: { type: 'string', description: 'Optional case-insensitive description search' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'create_product',
    description: 'Create a new catalog product/service.',
    inputSchema: {
      type: 'object',
      properties: {
        description: { type: 'string', description: 'Product or service description' },
        defaultPrice: { type: 'number', description: 'Default unit price (non-negative)' },
      },
      required: ['description', 'defaultPrice'],
      additionalProperties: false,
    },
  },
  {
    name: 'update_product',
    description: 'Update an existing catalog product/service by ID.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Product ID' },
        description: { type: 'string' },
        defaultPrice: { type: 'number' },
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_documents',
    description: 'List offers and/or invoices with optional filtering by type, status, customerId, or search text.',
    inputSchema: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: ['offer', 'invoice'] },
        status: { type: 'string' },
        customerId: { type: 'string' },
        search: { type: 'string', description: 'Matches documentNumber, documentTitle, or customer name/company' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_document',
    description: 'Get full details of a document by its ID or documentNumber.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Document ID' },
        documentNumber: { type: 'string', description: 'Document number (e.g. INV-2026-0001)' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'create_draft_document',
    description: 'Create a new draft offer or invoice. Respects automatic numbering and linked title settings.',
    inputSchema: {
      type: 'object',
      properties: {
        documentType: { type: 'string', enum: ['offer', 'invoice'] },
        customerId: { type: 'string', description: 'Existing customer ID' },
        documentTitle: { type: 'string', description: 'Optional custom title (auto-generated if omitted)' },
        documentNumber: { type: 'string', description: 'Optional custom document number (auto-generated if omitted)' },
        items: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              description: { type: 'string' },
              quantity: { type: 'number' },
              unitPrice: { type: 'number' },
            },
            required: ['description', 'quantity', 'unitPrice'],
          },
          minItems: 1,
        },
        paymentTermDays: { type: 'number' },
        taxRate: { type: 'number' },
        introText: { type: 'string' },
        notesText: { type: 'string' },
        footerText: { type: 'string' },
      },
      required: ['documentType', 'customerId', 'items'],
      additionalProperties: false,
    },
  },
  {
    name: 'update_draft_document',
    description: 'Update an existing draft offer or invoice. Refuses to edit non-draft documents.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Document ID (must be in draft status)' },
        documentTitle: { type: 'string' },
        items: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              description: { type: 'string' },
              quantity: { type: 'number' },
              unitPrice: { type: 'number' },
            },
            required: ['description', 'quantity', 'unitPrice'],
          },
        },
        paymentTermDays: { type: 'number' },
        taxRate: { type: 'number' },
        introText: { type: 'string' },
        notesText: { type: 'string' },
        footerText: { type: 'string' },
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
];

const MCP_RESOURCES = [
  {
    uri: 'crm://business',
    name: 'Business Profile',
    description: 'Current business details and bank info',
    mimeType: 'application/json',
  },
  {
    uri: 'crm://customers',
    name: 'Customers',
    description: 'All customers in the CRM',
    mimeType: 'application/json',
  },
  {
    uri: 'crm://products',
    name: 'Products',
    description: 'All catalog products and services',
    mimeType: 'application/json',
  },
  {
    uri: 'crm://documents',
    name: 'Documents',
    description: 'Summary list of all offers and invoices',
    mimeType: 'application/json',
  },
];

function generateDocumentNumber(
  settings: Omit<SettingsDto, 'storagePath'>,
  isOffer: boolean,
  date: Date = new Date()
): string {
  const year = date.getUTCFullYear().toString();
  const prefix = isOffer ? settings.offerPrefix : settings.invoicePrefix;
  const format = isOffer ? settings.offerNumberFormat : settings.invoiceNumberFormat;
  const globalCounter = isOffer ? settings.nextOfferNumber : settings.nextInvoiceNumber;
  const countersByYear = isOffer ? settings.offerCountersByYear : settings.invoiceCountersByYear;
  const yearCounter = countersByYear[year] ?? 1;
  const variables = buildDocumentNumberVariables(prefix, globalCounter, yearCounter, date);
  return formatDocumentNumber(format, variables);
}

function incrementCounters(
  settings: Omit<SettingsDto, 'storagePath'>,
  isOffer: boolean,
  year: string
): void {
  if (isOffer) {
    settings.nextOfferNumber++;
    if (settings.offerCountersByYear[year] === undefined) {
      settings.offerCountersByYear[year] = 1;
    }
    settings.offerCountersByYear[year]++;
  } else {
    settings.nextInvoiceNumber++;
    if (settings.invoiceCountersByYear[year] === undefined) {
      settings.invoiceCountersByYear[year] = 1;
    }
    settings.invoiceCountersByYear[year]++;
  }
}

function safeTokenEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function isLocalHostHeader(host: string | undefined): boolean {
  if (!host) return false;
  return /^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(host.trim());
}

export class McpService {
  private server: Server | null = null;
  private runningPort: number | null = null;
  private lastError: string | undefined = undefined;
  private appVersion: string;

  constructor(
    private readonly storage: StorageService,
    options: { appVersion?: string } = {}
  ) {
    this.appVersion = options.appVersion ?? '1.5.0';
  }

  /**
   * Ensure a persistent MCP token exists in settings and return it
   */
  async ensureToken(): Promise<string> {
    const existing = this.storage.getDatabase().settings.mcpToken;
    if (existing && existing.length >= 16) {
      return existing;
    }
    const token = randomBytes(24).toString('hex');
    await this.storage.updateDatabase((db) => {
      db.settings.mcpToken = token;
      db.settings.updatedAt = new Date().toISOString();
    });
    return token;
  }

  /**
   * Rotate the MCP Bearer token
   */
  async regenerateToken(): Promise<string> {
    const token = randomBytes(24).toString('hex');
    await this.storage.updateDatabase((db) => {
      db.settings.mcpToken = token;
      db.settings.updatedAt = new Date().toISOString();
    });
    return token;
  }

  /**
   * Synchronize the HTTP listener state with the current database settings
   */
  async syncWithSettings(): Promise<McpStatusDto> {
    const settings = this.storage.getDatabase().settings;
    const enabled = settings.mcpEnabled === true;
    const desiredPort = settings.mcpPort ?? DEFAULT_MCP_PORT;

    if (!enabled) {
      await this.stop();
      this.lastError = undefined;
      return this.getStatus();
    }

    await this.ensureToken();

    if (this.server && this.runningPort === desiredPort) {
      return this.getStatus();
    }

    await this.stop();
    await this.startOnPort(desiredPort);
    return this.getStatus();
  }

  getStatus(): McpStatusDto {
    const settings = this.storage.getDatabase().settings;
    const enabled = settings.mcpEnabled === true;
    const port = this.runningPort ?? settings.mcpPort ?? DEFAULT_MCP_PORT;
    const token = settings.mcpToken ?? '';

    return {
      enabled,
      running: this.server !== null,
      port,
      url: `http://127.0.0.1:${port}/mcp`,
      token,
      tools: MCP_TOOLS.map((t) => t.name),
      error: this.lastError,
    };
  }

  async stop(): Promise<void> {
    const current = this.server;
    this.server = null;
    this.runningPort = null;
    if (!current) return;

    await new Promise<void>((resolve) => {
      current.close(() => resolve());
      current.closeIdleConnections();
    });
  }

  private createExpressApp(): Express {
    const app = express();
    app.use(express.json({ limit: '2mb' }));

    // Auth + localhost DNS rebinding protection
    app.use((req: Request, res: Response, next) => {
      if (!isLocalHostHeader(req.header('host'))) {
        res.status(403).json({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32000, message: 'Forbidden host' },
        });
        return;
      }

      const expectedToken = this.storage.getDatabase().settings.mcpToken;
      if (!expectedToken) {
        res.status(503).json({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32000, message: 'MCP token not initialized' },
        });
        return;
      }

      const authHeader = req.header('authorization');
      const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : undefined;
      const providedToken = bearer ?? req.header('x-mcp-token') ?? '';

      if (!providedToken || !safeTokenEquals(providedToken, expectedToken)) {
        res.status(401).json({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32001, message: 'Unauthorized: invalid or missing Bearer token' },
        });
        return;
      }

      next();
    });

    app.post('/mcp', async (req: Request, res: Response): Promise<void> => {
      const body = req.body as JsonRpcRequest | JsonRpcRequest[];

      if (Array.isArray(body)) {
        const responses = [];
        for (const item of body) {
          const result = await this.handleJsonRpc(item);
          if (result !== null) responses.push(result);
        }
        if (responses.length === 0) {
          res.status(202).end();
          return;
        }
        res.json(responses);
        return;
      }

      const response = await this.handleJsonRpc(body);
      if (response === null) {
        // Notification (no id)
        res.status(202).end();
        return;
      }
      res.json(response);
    });

    app.get('/mcp', (_req: Request, res: Response): void => {
      res.status(405).json({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32000, message: 'Method Not Allowed. Use POST /mcp with JSON-RPC 2.0.' },
      });
    });

    app.delete('/mcp', (_req: Request, res: Response): void => {
      res.status(200).end();
    });

    return app;
  }

  private async startOnPort(port: number): Promise<void> {
    const app = this.createExpressApp();
    this.lastError = undefined;

    await new Promise<void>((resolve) => {
      const candidate = app.listen(port, '127.0.0.1');

      const onError = (err: NodeJS.ErrnoException): void => {
        this.lastError =
          err.code === 'EADDRINUSE'
            ? `Port ${port} is already in use`
            : err.message || 'Failed to start local MCP server';
        this.server = null;
        this.runningPort = null;
        resolve();
      };

      candidate.once('error', onError);
      candidate.once('listening', () => {
        candidate.removeListener('error', onError);
        this.server = candidate;
        this.runningPort = port;
        this.lastError = undefined;
        console.log(`🔌 Local MCP Server listening on http://127.0.0.1:${port}/mcp`);
        resolve();
      });
    });
  }

  /**
   * Handle a single JSON-RPC 2.0 MCP message (exposed publicly for unit tests)
   */
  async handleJsonRpc(
    request: unknown
  ): Promise<{ jsonrpc: '2.0'; id: string | number | null; result?: unknown; error?: JsonRpcError } | null> {
    const req = request as JsonRpcRequest | null | undefined;
    if (!req || typeof req !== 'object' || req.jsonrpc !== '2.0' || typeof req.method !== 'string') {
      return {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'Invalid JSON-RPC 2.0 request' },
      };
    }

    const id = req.id ?? null;
    const isNotification = req.id === undefined;

    try {
      switch (req.method) {
        case 'initialize':
          return {
            jsonrpc: '2.0',
            id,
            result: {
              protocolVersion: MCP_PROTOCOL_VERSION,
              capabilities: {
                tools: { listChanged: false },
                resources: { subscribe: false, listChanged: false },
              },
              serverInfo: {
                name: 'simpel-crm',
                version: this.appVersion,
              },
            },
          };

        case 'notifications/initialized':
          return isNotification ? null : { jsonrpc: '2.0', id, result: {} };

        case 'ping':
          return { jsonrpc: '2.0', id, result: {} };

        case 'tools/list':
          return {
            jsonrpc: '2.0',
            id,
            result: { tools: MCP_TOOLS },
          };

        case 'tools/call': {
          const name = typeof req.params?.name === 'string' ? req.params.name : '';
          const args =
            req.params?.arguments && typeof req.params.arguments === 'object'
              ? (req.params.arguments as Record<string, unknown>)
              : {};

          if (!name) {
            return {
              jsonrpc: '2.0',
              id,
              error: { code: -32602, message: 'Missing tool name' },
            };
          }

          try {
            const toolResult = await this.executeTool(name, args);
            return {
              jsonrpc: '2.0',
              id,
              result: {
                content: [{ type: 'text', text: JSON.stringify(toolResult, null, 2) }],
                isError: false,
              },
            };
          } catch (toolErr) {
            return {
              jsonrpc: '2.0',
              id,
              result: {
                content: [
                  {
                    type: 'text',
                    text: toolErr instanceof Error ? toolErr.message : String(toolErr),
                  },
                ],
                isError: true,
              },
            };
          }
        }

        case 'resources/list':
          return {
            jsonrpc: '2.0',
            id,
            result: { resources: MCP_RESOURCES },
          };

        case 'resources/read': {
          const uri = typeof req.params?.uri === 'string' ? req.params.uri : '';
          const resourceData = await this.readResource(uri);
          return {
            jsonrpc: '2.0',
            id,
            result: {
              contents: [
                {
                  uri,
                  mimeType: 'application/json',
                  text: JSON.stringify(resourceData, null, 2),
                },
              ],
            },
          };
        }

        default:
          if (isNotification) return null;
          return {
            jsonrpc: '2.0',
            id,
            error: { code: -32601, message: `Method not found: ${req.method}` },
          };
      }
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id,
        error: {
          code: -32603,
          message: err instanceof Error ? err.message : 'Internal error',
        },
      };
    }
  }

  private async readResource(uri: string): Promise<unknown> {
    const db = this.storage.getDatabase();
    switch (uri) {
      case 'crm://business':
        return db.business;
      case 'crm://customers':
        return db.customers;
      case 'crm://products':
        return db.products;
      case 'crm://documents': {
        const docs = await this.storage.listDocuments();
        return docs.map((d) => ({
          id: d.id,
          documentType: d.documentType,
          documentTitle: d.documentTitle,
          documentNumber: d.documentNumber,
          customerId: d.customerId,
          customerName: d.customer.company || d.customer.name,
          total: d.total,
          status: d.status,
          dueDate: d.dueDate,
          createdAt: d.createdAt,
        }));
      }
      default:
        throw new Error(`Unknown resource URI: ${uri}`);
    }
  }

  private async executeTool(name: string, args: Record<string, unknown>): Promise<unknown> {
    switch (name) {
      case 'get_business_info':
        return this.storage.getDatabase().business;

      case 'get_dashboard_summary': {
        const db = this.storage.getDatabase();
        const docs = await this.storage.listDocuments();
        const now = new Date();
        const invoices = docs.filter((d) => d.documentType === 'invoice');
        const offers = docs.filter((d) => d.documentType === 'offer');
        const paidInvoices = invoices.filter((d) => d.status === 'paid');
        const openInvoices = invoices.filter((d) => d.status === 'sent' || d.status === 'overdue');
        const overdueInvoices = openInvoices.filter((d) => new Date(d.dueDate) < now);

        return {
          currency: db.settings.currency,
          currencySymbol: db.settings.currencySymbol,
          customerCount: db.customers.length,
          productCount: db.products.length,
          offerCount: offers.length,
          invoiceCount: invoices.length,
          totalPaidRevenue: roundCurrency(paidInvoices.reduce((s, d) => s + d.total, 0)),
          totalOpenRevenue: roundCurrency(openInvoices.reduce((s, d) => s + d.total, 0)),
          overdueCount: overdueInvoices.length,
          overdueInvoices: overdueInvoices.map((d) => ({
            id: d.id,
            documentNumber: d.documentNumber,
            customerName: d.customer.company || d.customer.name,
            total: d.total,
            dueDate: d.dueDate,
          })),
        };
      }

      case 'list_customers': {
        const search = typeof args.search === 'string' ? args.search.trim().toLowerCase() : '';
        let customers = [...this.storage.getDatabase().customers];
        if (search) {
          customers = customers.filter(
            (c) =>
              c.name.toLowerCase().includes(search) ||
              c.email.toLowerCase().includes(search) ||
              (c.company && c.company.toLowerCase().includes(search))
          );
        }
        return { customers, total: customers.length };
      }

      case 'get_customer': {
        const id = typeof args.id === 'string' ? args.id : '';
        const customer = this.storage.getDatabase().customers.find((c) => c.id === id);
        if (!customer) throw new Error(`Customer not found: ${id}`);
        const docs = (await this.storage.listDocuments()).filter((d) => d.customerId === id);
        return {
          customer,
          documents: docs.map((d) => ({
            id: d.id,
            documentType: d.documentType,
            documentTitle: d.documentTitle,
            documentNumber: d.documentNumber,
            total: d.total,
            status: d.status,
            createdAt: d.createdAt,
          })),
        };
      }

      case 'create_customer': {
        const payload = assertCustomerCreatePayload(args);
        const now = new Date().toISOString();
        const customer: CustomerDto = {
          id: uuidv4(),
          name: payload.name,
          email: payload.email,
          phone: payload.phone,
          company: payload.company,
          address: payload.address,
          notes: payload.notes,
          createdAt: now,
          updatedAt: now,
        };
        await this.storage.updateDatabase((db) => {
          db.customers.push(customer);
        });
        return { customer };
      }

      case 'update_customer': {
        const id = typeof args.id === 'string' ? args.id : '';
        if (!id) throw new Error('Customer id is required');
        const payload = assertCustomerUpdatePayload(args);
        let updated: CustomerDto | null = null;
        await this.storage.updateDatabase((db) => {
          const idx = db.customers.findIndex((c) => c.id === id);
          const existing = idx === -1 ? undefined : db.customers[idx];
          if (!existing) throw new Error(`Customer not found: ${id}`);
          const nextCustomer: CustomerDto = {
            ...existing,
            ...payload,
            updatedAt: new Date().toISOString(),
          };
          updated = nextCustomer;
          db.customers[idx] = nextCustomer;
        });
        return { customer: updated };
      }

      case 'list_products': {
        const search = typeof args.search === 'string' ? args.search.trim().toLowerCase() : '';
        let products = [...this.storage.getDatabase().products];
        if (search) {
          products = products.filter((p) => p.description.toLowerCase().includes(search));
        }
        return { products, total: products.length };
      }

      case 'create_product': {
        const payload = assertProductCreatePayload(args);
        const now = new Date().toISOString();
        const product: ProductDto = {
          id: uuidv4(),
          description: payload.description,
          defaultPrice: payload.defaultPrice,
          createdAt: now,
          updatedAt: now,
        };
        await this.storage.updateDatabase((db) => {
          db.products.push(product);
        });
        return { product };
      }

      case 'update_product': {
        const id = typeof args.id === 'string' ? args.id : '';
        if (!id) throw new Error('Product id is required');
        const payload = assertProductUpdatePayload(args);
        let updated: ProductDto | null = null;
        await this.storage.updateDatabase((db) => {
          const products = db.products;
          const idx = products.findIndex((p) => p.id === id);
          const existing = idx === -1 ? undefined : products[idx];
          if (!existing) throw new Error(`Product not found: ${id}`);
          const nextProduct: ProductDto = {
            ...existing,
            ...payload,
            updatedAt: new Date().toISOString(),
          };
          updated = nextProduct;
          products[idx] = nextProduct;
          db.products = products;
        });
        return { product: updated };
      }

      case 'list_documents': {
        const type =
          args.type === 'offer' || args.type === 'invoice' ? (args.type as DocumentType) : undefined;
        let docs = await this.storage.listDocuments(type);
        if (typeof args.status === 'string' && args.status) {
          docs = docs.filter((d) => d.status === args.status);
        }
        if (typeof args.customerId === 'string' && args.customerId) {
          docs = docs.filter((d) => d.customerId === args.customerId);
        }
        if (typeof args.search === 'string' && args.search.trim()) {
          const q = args.search.trim().toLowerCase();
          docs = docs.filter(
            (d) =>
              d.documentNumber.toLowerCase().includes(q) ||
              d.documentTitle.toLowerCase().includes(q) ||
              d.customer.name.toLowerCase().includes(q) ||
              (d.customer.company && d.customer.company.toLowerCase().includes(q))
          );
        }
        return {
          documents: docs.map((d) => ({
            id: d.id,
            documentType: d.documentType,
            documentTitle: d.documentTitle,
            documentNumber: d.documentNumber,
            customerId: d.customerId,
            customerName: d.customer.company || d.customer.name,
            total: d.total,
            status: d.status,
            dueDate: d.dueDate,
            createdAt: d.createdAt,
          })),
          total: docs.length,
        };
      }

      case 'get_document': {
        let doc: DocumentDto | null = null;
        if (typeof args.id === 'string' && args.id) {
          doc =
            (await this.storage.loadDocument('invoice', args.id)) ??
            (await this.storage.loadDocument('offer', args.id));
        } else if (typeof args.documentNumber === 'string' && args.documentNumber) {
          doc =
            (await this.storage.loadDocumentByNumber('invoice', args.documentNumber)) ??
            (await this.storage.loadDocumentByNumber('offer', args.documentNumber));
        } else {
          throw new Error('Either id or documentNumber is required');
        }
        if (!doc) throw new Error('Document not found');
        return { document: doc };
      }

      case 'create_draft_document': {
        const documentType = assertValidDocumentType(args.documentType);
        const customerId = typeof args.customerId === 'string' ? args.customerId : '';
        if (!customerId) throw new Error('customerId is required');
        const validatedItems = assertDocumentItems(args.items);

        return this.storage.withLock(async () => {
          const db = this.storage.getDatabase();
          const customer = db.customers.find((c) => c.id === customerId);
          if (!customer) throw new Error(`Customer not found: ${customerId}`);

          const settings = db.settings;
          const now = new Date();
          const year = now.getUTCFullYear().toString();
          const isOffer = documentType === 'offer';

          let documentNumber: string;
          let shouldIncrementCounters = false;
          if (typeof args.documentNumber === 'string' && args.documentNumber.trim() !== '') {
            documentNumber = args.documentNumber.trim();
            assertSafeDocumentNumber(documentNumber);
          } else {
            documentNumber = generateDocumentNumber(settings, isOffer, now);
            assertSafeDocumentNumber(documentNumber);
            shouldIncrementCounters = true;
          }

          if (await this.storage.documentNumberExists(documentType, documentNumber)) {
            throw new Error(`Document number "${documentNumber}" already exists`);
          }

          const items: DocumentItemDto[] = validatedItems.map((item) => ({
            id: uuidv4(),
            description: item.description,
            quantity: item.quantity,
            unitPrice: item.unitPrice,
            total: roundCurrency(item.quantity * item.unitPrice),
          }));

          const subtotal = roundCurrency(items.reduce((sum, item) => sum + item.total, 0));
          const taxRate =
            args.taxRate !== undefined && isFiniteNumber(args.taxRate)
              ? args.taxRate
              : settings.defaultTaxRate;
          const { taxAmount, total } = calculateTax(subtotal, taxRate);

          const paymentTermDays =
            args.paymentTermDays !== undefined && isFiniteNumber(args.paymentTermDays)
              ? args.paymentTermDays
              : settings.defaultPaymentTermDays;
          const dueDate = new Date(now.getTime() + paymentTermDays * 24 * 60 * 60 * 1000);

          const baseTitle = isOffer ? settings.labels.offerTitle : settings.labels.invoiceTitle;
          const linkTitle = settings.linkTitleToDocumentNumber ?? true;
          const defaultTitle = linkTitle ? `${baseTitle} ${documentNumber}` : baseTitle;
          const customTitle =
            typeof args.documentTitle === 'string' && args.documentTitle.trim()
              ? args.documentTitle.trim()
              : undefined;

          const initialStatus: DocumentStatus = 'draft';
          const statusHistory: StatusLogEntryDto[] = [
            { timestamp: now.toISOString(), fromStatus: null, toStatus: initialStatus },
          ];

          const document: DocumentDto = {
            id: uuidv4(),
            documentType,
            documentTitle: customTitle ?? defaultTitle,
            documentNumber,
            customerId,
            customer: {
              name: customer.name,
              company: customer.company,
              street: customer.address?.street ?? '',
              postalCode: customer.address?.postalCode ?? '',
              city: customer.address?.city ?? '',
              country: customer.address?.country ?? '',
            },
            items,
            subtotal,
            taxRate,
            taxAmount,
            total,
            paymentTermDays,
            dueDate: dueDate.toISOString(),
            introText:
              typeof args.introText === 'string' ? args.introText : settings.defaultIntroText,
            notesText: typeof args.notesText === 'string' ? args.notesText : undefined,
            footerText:
              typeof args.footerText === 'string' ? args.footerText : settings.defaultFooterText,
            status: initialStatus,
            statusHistory,
            createdAt: now.toISOString(),
            updatedAt: now.toISOString(),
          };

          await this.storage.saveDocument(document);

          if (shouldIncrementCounters) {
            incrementCounters(db.settings, isOffer, year);
            db.settings.updatedAt = now.toISOString();
            await this.storage.saveDatabase();
          }

          return { document };
        });
      }

      case 'update_draft_document': {
        const id = typeof args.id === 'string' ? args.id : '';
        if (!id) throw new Error('Document id is required');

        return this.storage.withLock(async () => {
          const existing =
            (await this.storage.loadDocument('invoice', id)) ??
            (await this.storage.loadDocument('offer', id));
          if (!existing) throw new Error(`Document not found: ${id}`);
          if (existing.status !== 'draft') {
            throw new Error(
              `Only draft documents can be edited via MCP (current status: ${existing.status})`
            );
          }

          const items: DocumentItemDto[] =
            args.items !== undefined
              ? assertDocumentItems(args.items).map((item) => ({
                  id: uuidv4(),
                  description: item.description,
                  quantity: item.quantity,
                  unitPrice: item.unitPrice,
                  total: roundCurrency(item.quantity * item.unitPrice),
                }))
              : existing.items;

          const subtotal = roundCurrency(items.reduce((sum, item) => sum + item.total, 0));
          const taxRate =
            args.taxRate !== undefined && isFiniteNumber(args.taxRate)
              ? args.taxRate
              : existing.taxRate;
          const { taxAmount, total } = calculateTax(subtotal, taxRate);

          const paymentTermDays =
            args.paymentTermDays !== undefined && isFiniteNumber(args.paymentTermDays)
              ? args.paymentTermDays
              : existing.paymentTermDays;
          const created = new Date(existing.createdAt);
          const dueDate = new Date(created.getTime() + paymentTermDays * 24 * 60 * 60 * 1000);

          const updated: DocumentDto = {
            ...existing,
            documentTitle:
              typeof args.documentTitle === 'string' && args.documentTitle.trim()
                ? args.documentTitle.trim()
                : existing.documentTitle,
            items,
            subtotal,
            taxRate,
            taxAmount,
            total,
            paymentTermDays,
            dueDate: dueDate.toISOString(),
            introText: typeof args.introText === 'string' ? args.introText : existing.introText,
            notesText: typeof args.notesText === 'string' ? args.notesText : existing.notesText,
            footerText: typeof args.footerText === 'string' ? args.footerText : existing.footerText,
            updatedAt: new Date().toISOString(),
          };

          await this.storage.saveDocument(updated);
          return { document: updated };
        });
      }

      default:
        throw new Error(`Unknown tool: ${name}`);
    }
  }
}
