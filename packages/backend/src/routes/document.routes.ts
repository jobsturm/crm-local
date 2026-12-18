/**
 * Document Routes (Offers & Invoices)
 *
 * GET    /api/documents                    - List all documents (with type filter)
 * GET    /api/documents/offers             - List offers only
 * GET    /api/documents/invoices           - List invoices only
 * GET    /api/documents/:id                - Get full document by ID
 * POST   /api/documents                    - Create document
 * PUT    /api/documents/:id                - Update document
 * DELETE /api/documents/:id                - Delete document
 * POST   /api/documents/convert-to-invoice - Convert offer to invoice
 */

import { Router, Request, Response, NextFunction } from 'express';
import { v4 as uuidv4 } from 'uuid';
import type { StorageService } from '../services/storage.service.js';
import type {
  DocumentDto,
  DocumentSummaryDto,
  CreateDocumentDto,
  UpdateDocumentDto,
  DocumentListResponseDto,
  DocumentResponseDto,
  StatusLogEntryDto,
  DocumentStatus,
  CustomerDto,
  CreateDocumentItemDto,
  DocumentItemDto,
  SettingsDto,
  ConvertOfferToInvoiceDto,
} from '@crm-local/shared';
import { calculateTax, roundCurrency } from '@crm-local/shared';
import {
  formatDocumentNumber,
  buildDocumentNumberVariables,
} from '@crm-local/shared/utils';
import { notFound, badRequest, conflict } from '../middleware/error-handler.js';
import {
  assertPlainObject,
  assertDocumentItems,
  assertSafeDocumentNumber,
  assertValidDocumentType,
  assertValidStatus,
  isFiniteNumber,
} from '../utils/validation.js';

/**
 * Generate a document number using the template system
 */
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

/**
 * Increment document counters after successful document creation
 */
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

interface IdParams {
  id: string;
}

interface DocumentQueryParams {
  type?: 'offer' | 'invoice';
}

export function createDocumentRoutes(storage: StorageService): Router {
  const router = Router();

  function toSummary(doc: DocumentDto): DocumentSummaryDto {
    return {
      id: doc.id,
      documentType: doc.documentType,
      documentNumber: doc.documentNumber,
      customerId: doc.customerId,
      customerName: doc.customer.name,
      total: doc.total,
      status: doc.status,
      dueDate: doc.dueDate,
      createdAt: doc.createdAt,
    };
  }

  // List all documents (with optional type filter)
  router.get(
    '/',
    async (
      req: Request<object, DocumentListResponseDto, object, DocumentQueryParams>,
      res: Response<DocumentListResponseDto>,
      next: NextFunction
    ): Promise<void> => {
      try {
        const typeFilter = req.query.type as string | undefined;
        if (typeFilter !== undefined && typeFilter !== 'offer' && typeFilter !== 'invoice') {
          next(badRequest('Invalid document type filter'));
          return;
        }
        const documents = await storage.listDocuments(typeFilter);
        const summaries = documents.map(toSummary);

        res.json({
          documents: summaries,
          total: summaries.length,
        });
      } catch (error) {
        next(error);
      }
    }
  );

  // List offers only
  router.get(
    '/offers',
    async (
      _req: Request,
      res: Response<DocumentListResponseDto>,
      next: NextFunction
    ): Promise<void> => {
      try {
        const documents = await storage.listDocuments('offer');
        const summaries = documents.map(toSummary);

        res.json({
          documents: summaries,
          total: summaries.length,
        });
      } catch (error) {
        next(error);
      }
    }
  );

  // List invoices only
  router.get(
    '/invoices',
    async (
      _req: Request,
      res: Response<DocumentListResponseDto>,
      next: NextFunction
    ): Promise<void> => {
      try {
        const documents = await storage.listDocuments('invoice');
        const summaries = documents.map(toSummary);

        res.json({
          documents: summaries,
          total: summaries.length,
        });
      } catch (error) {
        next(error);
      }
    }
  );

  // Get document by ID
  router.get(
    '/:id',
    async (
      req: Request<IdParams>,
      res: Response<DocumentResponseDto>,
      next: NextFunction
    ): Promise<void> => {
      try {
        let document = await storage.loadDocument('offer', req.params.id);
        if (!document) {
          document = await storage.loadDocument('invoice', req.params.id);
        }

        if (!document) {
          next(notFound(`Document not found: ${req.params.id}`));
          return;
        }

        res.json({ document });
      } catch (error) {
        next(error);
      }
    }
  );

  // Create document
  router.post(
    '/',
    async (
      req: Request<object, DocumentResponseDto, CreateDocumentDto>,
      res: Response<DocumentResponseDto>,
      next: NextFunction
    ): Promise<void> => {
      try {
        const raw = assertPlainObject(req.body);
        const documentType = assertValidDocumentType(raw.documentType);
        const validatedItems = assertDocumentItems(raw.items);

        if (typeof raw.customerId !== 'string' || !raw.customerId) {
          next(badRequest('customerId is required'));
          return;
        }
        if (raw.taxRate !== undefined && (!isFiniteNumber(raw.taxRate) || raw.taxRate < 0 || raw.taxRate > 100)) {
          next(badRequest('taxRate must be a finite number between 0 and 100'));
          return;
        }
        if (raw.paymentTermDays !== undefined && (!isFiniteNumber(raw.paymentTermDays) || raw.paymentTermDays < 0 || raw.paymentTermDays > 3650)) {
          next(badRequest('paymentTermDays must be a finite number between 0 and 3650'));
          return;
        }

        const data = req.body;

        const created = await storage.withLock(async () => {
          const db = storage.getDatabase();
          const customer = db.customers.find((c: CustomerDto) => c.id === data.customerId);
          if (!customer) {
            throw notFound(`Customer not found: ${data.customerId}`);
          }

          const settings = db.settings;
          const now = new Date();
          const year = now.getUTCFullYear().toString();
          const isOffer = documentType === 'offer';

          let documentNumber: string;
          let shouldIncrementCounters = false;
          if (data.documentNumber !== undefined && data.documentNumber !== '') {
            assertSafeDocumentNumber(data.documentNumber);
            documentNumber = data.documentNumber;
          } else {
            documentNumber = generateDocumentNumber(settings, isOffer, now);
            assertSafeDocumentNumber(documentNumber);
            shouldIncrementCounters = true;
          }

          if (await storage.documentNumberExists(documentType, documentNumber)) {
            throw conflict(`Document number "${documentNumber}" already exists`);
          }

          const items: DocumentItemDto[] = validatedItems.map((item: CreateDocumentItemDto) => ({
            id: uuidv4(),
            description: item.description,
            quantity: item.quantity,
            unitPrice: item.unitPrice,
            total: roundCurrency(item.quantity * item.unitPrice),
          }));

          const subtotal = roundCurrency(
            items.reduce((sum: number, item: DocumentItemDto) => sum + item.total, 0)
          );
          const taxRate = data.taxRate ?? settings.defaultTaxRate;
          const { taxAmount, total } = calculateTax(subtotal, taxRate);

          const paymentTermDays = data.paymentTermDays ?? settings.defaultPaymentTermDays;
          const dueDate = new Date(now.getTime() + paymentTermDays * 24 * 60 * 60 * 1000);
          const baseTitle = isOffer ? settings.labels.offerTitle : settings.labels.invoiceTitle;
          const linkTitle = settings.linkTitleToDocumentNumber ?? true;
          const defaultTitle = linkTitle ? `${baseTitle} ${documentNumber}` : baseTitle;

          const initialStatus: DocumentStatus = 'draft';
          const statusHistory: StatusLogEntryDto[] = [
            {
              timestamp: now.toISOString(),
              fromStatus: null,
              toStatus: initialStatus,
            },
          ];

          const document: DocumentDto = {
            id: uuidv4(),
            documentType,
            documentTitle: data.documentTitle?.trim() || defaultTitle,
            documentNumber,
            customerId: data.customerId,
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
            introText: data.introText ?? settings.defaultIntroText,
            notesText: data.notesText,
            footerText: data.footerText ?? settings.defaultFooterText,
            status: initialStatus,
            statusHistory,
            createdAt: now.toISOString(),
            updatedAt: now.toISOString(),
          };

          // Save document file
          await storage.saveDocument(document);

          // Update counters in settings atomically with rollback
          if (shouldIncrementCounters) {
            const dbSnapshot = structuredClone(db);
            try {
              incrementCounters(db.settings, isOffer, year);
              db.settings.updatedAt = now.toISOString();
              await storage.saveDatabase();
            } catch (err) {
              Object.assign(db, dbSnapshot);
              await storage.deleteDocument(document).catch(() => undefined);
              throw err;
            }
          }

          return document;
        });

        res.status(201).json({ document: created });
      } catch (error) {
        next(error);
      }
    }
  );

  // Update document
  router.put(
    '/:id',
    async (
      req: Request<IdParams, DocumentResponseDto, UpdateDocumentDto>,
      res: Response<DocumentResponseDto>,
      next: NextFunction
    ): Promise<void> => {
      try {
        assertPlainObject(req.body);
        const data = req.body;

        if (data.taxRate !== undefined && (!isFiniteNumber(data.taxRate) || data.taxRate < 0 || data.taxRate > 100)) {
          next(badRequest('taxRate must be a finite number between 0 and 100'));
          return;
        }
        if (data.paymentTermDays !== undefined && (!isFiniteNumber(data.paymentTermDays) || data.paymentTermDays < 0 || data.paymentTermDays > 3650)) {
          next(badRequest('paymentTermDays must be a finite number between 0 and 3650'));
          return;
        }

        const updatedDoc = await storage.withLock(async () => {
          let found = await storage.findDocumentPathById('offer', req.params.id);
          if (!found) {
            found = await storage.findDocumentPathById('invoice', req.params.id);
          }
          if (!found) {
            throw notFound(`Document not found: ${req.params.id}`);
          }

          const document = found.document;
          const oldFilePath = found.filePath;
          const isFinalizedInvoice =
            document.documentType === 'invoice' && document.status !== 'draft';

          // Validate status if supplied
          let nextStatus = document.status;
          if (data.status !== undefined) {
            nextStatus = assertValidStatus(document.documentType, data.status);
            if (isFinalizedInvoice && nextStatus === 'draft') {
              throw badRequest('Finalized invoices cannot be reverted to draft');
            }
          }

          // Enforce immutability of finalized invoices (sent, paid, overdue, cancelled)
          if (isFinalizedInvoice) {
            const triesContentEdit =
              data.items !== undefined ||
              data.taxRate !== undefined ||
              (data.documentNumber !== undefined && data.documentNumber !== document.documentNumber) ||
              (data.customerId !== undefined && data.customerId !== document.customerId) ||
              (data.paymentTermDays !== undefined && data.paymentTermDays !== document.paymentTermDays) ||
              (data.documentTitle !== undefined && data.documentTitle !== document.documentTitle);
            if (triesContentEdit) {
              throw badRequest('Finalized invoices cannot be modified; only status or notes can be updated');
            }
          }

          const now = new Date().toISOString();
          const statusHistory = [...document.statusHistory];

          if (data.status !== undefined && nextStatus !== document.status) {
            statusHistory.push({
              timestamp: now,
              fromStatus: document.status,
              toStatus: nextStatus,
              note: data.statusNote,
            });
          }

          let items = document.items;
          let subtotal = document.subtotal;
          const nextTaxRate = data.taxRate ?? document.taxRate;
          let taxAmount = document.taxAmount;
          let total = document.total;

          if (data.items !== undefined) {
            const validatedItems = assertDocumentItems(data.items);
            items = validatedItems.map((item: CreateDocumentItemDto) => ({
              id: uuidv4(),
              description: item.description,
              quantity: item.quantity,
              unitPrice: item.unitPrice,
              total: roundCurrency(item.quantity * item.unitPrice),
            }));
            subtotal = roundCurrency(
              items.reduce((sum: number, item: DocumentItemDto) => sum + item.total, 0)
            );
            ({ taxAmount, total } = calculateTax(subtotal, nextTaxRate));
          } else if (data.taxRate !== undefined && data.taxRate !== document.taxRate) {
            // Recalculate tax even when items were not resent
            ({ taxAmount, total } = calculateTax(subtotal, nextTaxRate));
          }

          // Recalculate due date if payment terms changed (including 0)
          let dueDate = document.dueDate;
          if (
            data.paymentTermDays !== undefined &&
            data.paymentTermDays !== document.paymentTermDays
          ) {
            const createdAt = new Date(document.createdAt);
            dueDate = new Date(
              createdAt.getTime() + data.paymentTermDays * 24 * 60 * 60 * 1000
            ).toISOString();
          }

          let documentNumber = document.documentNumber;
          const documentNumberChanged =
            data.documentNumber !== undefined && data.documentNumber !== document.documentNumber;
          if (documentNumberChanged) {
            if (document.status !== 'draft') {
              throw badRequest('Document number can only be changed for draft documents');
            }
            const requestedNumber = data.documentNumber as string;
            assertSafeDocumentNumber(requestedNumber);
            if (
              await storage.documentNumberExists(
                document.documentType,
                requestedNumber,
                document.id
              )
            ) {
              throw conflict(`Document number "${requestedNumber}" already exists`);
            }
            documentNumber = requestedNumber;
          }

          const updated: DocumentDto = {
            ...document,
            documentTitle: data.documentTitle ?? document.documentTitle,
            documentNumber,
            items,
            subtotal,
            taxRate: nextTaxRate,
            taxAmount,
            total,
            paymentTermDays: data.paymentTermDays ?? document.paymentTermDays,
            dueDate,
            introText: data.introText ?? document.introText,
            notesText: data.notesText ?? document.notesText,
            footerText: data.footerText ?? document.footerText,
            status: nextStatus,
            statusHistory,
            updatedAt: now,
          };

          if (data.customerId && data.customerId !== document.customerId) {
            const db = storage.getDatabase();
            const customer = db.customers.find((c: CustomerDto) => c.id === data.customerId);
            if (!customer) {
              throw notFound(`Customer not found: ${data.customerId}`);
            }
            updated.customerId = data.customerId;
            updated.customer = {
              name: customer.name,
              company: customer.company,
              street: customer.address?.street ?? '',
              postalCode: customer.address?.postalCode ?? '',
              city: customer.address?.city ?? '',
              country: customer.address?.country ?? '',
            };
          }

          // Save new file BEFORE deleting old file on rename to avoid data loss
          await storage.saveDocument(updated);
          if (documentNumberChanged) {
            await storage.deleteDocumentFile(document.documentType, oldFilePath);
          }

          return updated;
        });

        res.json({ document: updatedDoc });
      } catch (error) {
        next(error);
      }
    }
  );

  // Delete document
  router.delete(
    '/:id',
    async (req: Request<IdParams>, res: Response, next: NextFunction): Promise<void> => {
      try {
        await storage.withLock(async () => {
          let found = await storage.findDocumentPathById('offer', req.params.id);
          if (!found) {
            found = await storage.findDocumentPathById('invoice', req.params.id);
          }

          if (!found) {
            throw notFound(`Document not found: ${req.params.id}`);
          }

          if (
            found.document.documentType === 'invoice' &&
            found.document.status !== 'draft' &&
            found.document.status !== 'cancelled'
          ) {
            throw badRequest('Sent, paid, or overdue invoices cannot be deleted');
          }

          await storage.deleteDocumentFile(found.document.documentType, found.filePath);
        });
        res.status(204).send();
      } catch (error) {
        next(error);
      }
    }
  );

  // Convert offer to invoice
  router.post(
    '/convert-to-invoice',
    async (
      req: Request<object, DocumentResponseDto, ConvertOfferToInvoiceDto>,
      res: Response<DocumentResponseDto>,
      next: NextFunction
    ): Promise<void> => {
      try {
        assertPlainObject(req.body);
        const { offerId, paymentTermDays, notesText, footerText } = req.body;

        if (!offerId || typeof offerId !== 'string') {
          next(badRequest('offerId is required'));
          return;
        }
        if (paymentTermDays !== undefined && (!isFiniteNumber(paymentTermDays) || paymentTermDays < 0 || paymentTermDays > 3650)) {
          next(badRequest('paymentTermDays must be a finite number between 0 and 3650'));
          return;
        }

        const createdInvoice = await storage.withLock(async () => {
          const offer = await storage.loadDocument('offer', offerId);
          if (!offer) {
            throw notFound(`Offer not found: ${offerId}`);
          }
          if (offer.documentType !== 'offer') {
            throw badRequest('Document is not an offer');
          }
          if (offer.convertedToInvoiceId) {
            throw conflict('Offer has already been converted to an invoice');
          }
          if (offer.status === 'cancelled') {
            throw badRequest('Cancelled offers cannot be converted to an invoice');
          }

          const db = storage.getDatabase();
          const settings = db.settings;
          const now = new Date();
          const year = now.getUTCFullYear().toString();

          const invoiceNumber = generateDocumentNumber(settings, false, now);
          assertSafeDocumentNumber(invoiceNumber);
          if (await storage.documentNumberExists('invoice', invoiceNumber)) {
            throw conflict(`Generated invoice number "${invoiceNumber}" already exists`);
          }

          const terms = paymentTermDays ?? offer.paymentTermDays;
          const dueDate = new Date(now.getTime() + terms * 24 * 60 * 60 * 1000);

          const linkTitle = settings.linkTitleToDocumentNumber ?? true;
          const invoiceTitle = linkTitle
            ? `${settings.labels.invoiceTitle} ${invoiceNumber}`
            : settings.labels.invoiceTitle;

          const invoice: DocumentDto = {
            ...offer,
            id: uuidv4(),
            documentType: 'invoice',
            documentTitle: invoiceTitle,
            documentNumber: invoiceNumber,
            paymentTermDays: terms,
            dueDate: dueDate.toISOString(),
            notesText: notesText ?? offer.notesText,
            footerText: footerText ?? offer.footerText,
            status: 'draft',
            statusHistory: [
              {
                timestamp: now.toISOString(),
                fromStatus: null,
                toStatus: 'draft',
                note: `Converted from offer ${offer.documentNumber}`,
              },
            ],
            createdAt: now.toISOString(),
            updatedAt: now.toISOString(),
            convertedFromOfferId: offer.id,
            convertedToInvoiceId: undefined,
          };

          await storage.saveDocument(invoice);

          const updatedOffer: DocumentDto = {
            ...offer,
            status: 'accepted',
            statusHistory: [
              ...offer.statusHistory,
              {
                timestamp: now.toISOString(),
                fromStatus: offer.status,
                toStatus: 'accepted',
                note: `Converted to invoice ${invoiceNumber}`,
              },
            ],
            updatedAt: now.toISOString(),
            convertedToInvoiceId: invoice.id,
          };

          try {
            await storage.saveDocument(updatedOffer);
            const dbSnapshot = structuredClone(db);
            try {
              incrementCounters(db.settings, false, year);
              db.settings.updatedAt = now.toISOString();
              await storage.saveDatabase();
            } catch (err) {
              Object.assign(db, dbSnapshot);
              throw err;
            }
          } catch (err) {
            await storage.deleteDocument(invoice).catch(() => undefined);
            await storage.saveDocument(offer).catch(() => undefined);
            throw err;
          }

          return invoice;
        });

        res.status(201).json({ document: createdInvoice });
      } catch (error) {
        next(error);
      }
    }
  );

  return router;
}
