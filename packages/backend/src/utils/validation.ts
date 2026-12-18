/**
 * Runtime Request Validation Helpers
 *
 * Enforces strict runtime validation on incoming API payloads and throws
 * ApiError(400) on invalid inputs.
 */

import {
  OFFER_STATUSES,
  INVOICE_STATUSES,
  type DocumentType,
  type DocumentStatus,
  type CreateDocumentItemDto,
  type CreateCustomerDto,
  type UpdateCustomerDto,
  type CreateProductDto,
  type UpdateProductDto,
  type UpdateSettingsDto,
} from '@crm-local/shared';
import { validateDocumentNumber, validateTemplate, ILLEGAL_FILENAME_CHARS } from '@crm-local/shared/utils';
import { badRequest } from '../middleware/error-handler.js';

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function assertPlainObject(value: unknown, label = 'Request body'): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw badRequest(`${label} must be a JSON object`);
  }
  return value as Record<string, unknown>;
}

export function assertNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw badRequest(`${field} is required and must be a non-empty string`);
  }
  return value;
}

export function assertOptionalString(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') {
    throw badRequest(`${field} must be a string`);
  }
  return value;
}

export function assertSafeDocumentNumber(value: string): void {
  const result = validateDocumentNumber(value);
  if (!result.valid) {
    throw badRequest(result.error ?? 'Invalid document number');
  }
}

export function assertValidDocumentType(value: unknown): DocumentType {
  if (value !== 'offer' && value !== 'invoice') {
    throw badRequest('documentType must be "offer" or "invoice"');
  }
  return value;
}

export function assertValidStatus(docType: DocumentType, status: unknown): DocumentStatus {
  if (typeof status !== 'string') {
    throw badRequest('status must be a string');
  }
  const allowed: readonly string[] = docType === 'offer' ? OFFER_STATUSES : INVOICE_STATUSES;
  if (!allowed.includes(status)) {
    throw badRequest(`Invalid status "${status}" for ${docType}`);
  }
  return status as DocumentStatus;
}

export function assertDocumentItems(items: unknown): CreateDocumentItemDto[] {
  if (!Array.isArray(items) || items.length === 0) {
    throw badRequest('At least one item is required');
  }

  return items.map((raw, idx) => {
    const item = assertPlainObject(raw, `items[${idx}]`);
    const description = assertNonEmptyString(item.description, `items[${idx}].description`);
    if (!isFiniteNumber(item.quantity) || item.quantity <= 0) {
      throw badRequest(`items[${idx}].quantity must be a positive finite number`);
    }
    if (!isFiniteNumber(item.unitPrice) || item.unitPrice < 0) {
      throw badRequest(`items[${idx}].unitPrice must be a non-negative finite number`);
    }
    return {
      description,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
    };
  });
}

export function assertCustomerCreatePayload(body: unknown): CreateCustomerDto {
  const raw = assertPlainObject(body);
  const name = assertNonEmptyString(raw.name, 'name');
  const email = assertNonEmptyString(raw.email, 'email');
  return {
    name,
    email,
    phone: assertOptionalString(raw.phone, 'phone') ?? '',
    company: assertOptionalString(raw.company, 'company'),
    address: raw.address && typeof raw.address === 'object' && !Array.isArray(raw.address)
      ? (raw.address as CreateCustomerDto['address'])
      : undefined,
    notes: assertOptionalString(raw.notes, 'notes'),
  };
}

export function assertCustomerUpdatePayload(body: unknown): UpdateCustomerDto {
  const raw = assertPlainObject(body);
  const result: UpdateCustomerDto = {};
  if (raw.name !== undefined) result.name = assertNonEmptyString(raw.name, 'name');
  if (raw.email !== undefined) result.email = assertNonEmptyString(raw.email, 'email');
  if (raw.phone !== undefined) result.phone = assertOptionalString(raw.phone, 'phone') ?? '';
  if (raw.company !== undefined) result.company = assertOptionalString(raw.company, 'company');
  if (raw.notes !== undefined) result.notes = assertOptionalString(raw.notes, 'notes');
  if (raw.address !== undefined) {
    if (!raw.address || typeof raw.address !== 'object' || Array.isArray(raw.address)) {
      throw badRequest('address must be an object');
    }
    result.address = raw.address as UpdateCustomerDto['address'];
  }
  return result;
}

export function assertProductCreatePayload(body: unknown): CreateProductDto {
  const raw = assertPlainObject(body);
  const description = assertNonEmptyString(raw.description, 'description');
  if (!isFiniteNumber(raw.defaultPrice) || raw.defaultPrice < 0) {
    throw badRequest('Default price is required and must be a non-negative number');
  }
  return {
    description,
    defaultPrice: raw.defaultPrice,
  };
}

export function assertProductUpdatePayload(body: unknown): UpdateProductDto {
  const raw = assertPlainObject(body);
  const result: UpdateProductDto = {};
  if (raw.description !== undefined) {
    result.description = assertNonEmptyString(raw.description, 'description');
  }
  if (raw.defaultPrice !== undefined) {
    if (!isFiniteNumber(raw.defaultPrice) || raw.defaultPrice < 0) {
      throw badRequest('defaultPrice must be a non-negative number');
    }
    result.defaultPrice = raw.defaultPrice;
  }
  return result;
}

export function assertSettingsPayload(body: unknown): UpdateSettingsDto {
  const raw = assertPlainObject(body) as UpdateSettingsDto;

  if (raw.defaultTaxRate !== undefined && (!isFiniteNumber(raw.defaultTaxRate) || raw.defaultTaxRate < 0 || raw.defaultTaxRate > 100)) {
    throw badRequest('defaultTaxRate must be between 0 and 100');
  }
  if (raw.defaultPaymentTermDays !== undefined && (!isFiniteNumber(raw.defaultPaymentTermDays) || raw.defaultPaymentTermDays < 0 || raw.defaultPaymentTermDays > 3650)) {
    throw badRequest('defaultPaymentTermDays must be between 0 and 3650');
  }
  if (raw.nextOfferNumber !== undefined && (!isFiniteNumber(raw.nextOfferNumber) || !Number.isInteger(raw.nextOfferNumber) || raw.nextOfferNumber < 1)) {
    throw badRequest('nextOfferNumber must be a positive integer');
  }
  if (raw.nextInvoiceNumber !== undefined && (!isFiniteNumber(raw.nextInvoiceNumber) || !Number.isInteger(raw.nextInvoiceNumber) || raw.nextInvoiceNumber < 1)) {
    throw badRequest('nextInvoiceNumber must be a positive integer');
  }
  if (raw.fiscalYearStartMonth !== undefined && (!isFiniteNumber(raw.fiscalYearStartMonth) || !Number.isInteger(raw.fiscalYearStartMonth) || raw.fiscalYearStartMonth < 1 || raw.fiscalYearStartMonth > 12)) {
    throw badRequest('fiscalYearStartMonth must be an integer between 1 and 12');
  }
  if (raw.offerPrefix !== undefined) {
    if (typeof raw.offerPrefix !== 'string' || ILLEGAL_FILENAME_CHARS.test(raw.offerPrefix) || raw.offerPrefix.includes('..')) {
      throw badRequest('offerPrefix contains invalid filename characters');
    }
  }
  if (raw.invoicePrefix !== undefined) {
    if (typeof raw.invoicePrefix !== 'string' || ILLEGAL_FILENAME_CHARS.test(raw.invoicePrefix) || raw.invoicePrefix.includes('..')) {
      throw badRequest('invoicePrefix contains invalid filename characters');
    }
  }
  if (raw.offerNumberFormat !== undefined) {
    const check = validateTemplate(raw.offerNumberFormat);
    if (!check.valid) {
      throw badRequest(check.errors[0] ?? 'Invalid offerNumberFormat');
    }
  }
  if (raw.invoiceNumberFormat !== undefined) {
    const check = validateTemplate(raw.invoiceNumberFormat);
    if (!check.valid) {
      throw badRequest(check.errors[0] ?? 'Invalid invoiceNumberFormat');
    }
  }
  if (raw.linkTitleToDocumentNumber !== undefined && typeof raw.linkTitleToDocumentNumber !== 'boolean') {
    throw badRequest('linkTitleToDocumentNumber must be a boolean');
  }
  if (raw.mcpEnabled !== undefined && typeof raw.mcpEnabled !== 'boolean') {
    throw badRequest('mcpEnabled must be a boolean');
  }
  if (
    raw.mcpPort !== undefined &&
    (!isFiniteNumber(raw.mcpPort) || !Number.isInteger(raw.mcpPort) || raw.mcpPort < 1024 || raw.mcpPort > 65535)
  ) {
    throw badRequest('mcpPort must be an integer between 1024 and 65535');
  }
  if (raw.mcpToken !== undefined && typeof raw.mcpToken !== 'string') {
    throw badRequest('mcpToken must be a string');
  }

  return raw;
}
