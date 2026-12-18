/**
 * API Client for CRM Backend
 *
 * Hardened with timeouts, idempotent GET retries, session auth token,
 * dynamic backend port refresh on restart, and safe URL encoding.
 */

import type {
  CustomerDto,
  CustomerListResponseDto,
  CustomerResponseDto,
  CreateCustomerDto,
  UpdateCustomerDto,
  BusinessDto,
  BusinessResponseDto,
  UpdateBusinessDto,
  SettingsDto,
  SettingsResponseDto,
  UpdateSettingsDto,
  ChangeStoragePathResponseDto,
  ResetDataResponseDto,
  ValidatePathResultDto,
  DocumentDto,
  DocumentSummaryDto,
  DocumentListResponseDto,
  DocumentResponseDto,
  CreateDocumentDto,
  UpdateDocumentDto,
  DocumentType,
  FinancialOverviewDto,
  FinancialOverviewResponseDto,
  FinancialOverviewParamsDto,
  DashboardStatsDto,
  DashboardResponseDto,
  ProductDto,
  ProductListResponseDto,
  ProductResponseDto,
  CreateProductDto,
  UpdateProductDto,
  BackupResultDto,
  BackupInfoDto,
  VaultStatusDto,
  VaultRunResultDto,
  VaultVerifyResultDto,
  VaultRestoreResultDto,
  VaultSnapshotReason,
  McpStatusDto,
} from '@crm-local/shared';

let API_BASE = '/api';
let authToken = '';
let apiBasePromise: Promise<void> | null = null;
let backendListenerRegistered = false;

const isElectron = typeof window !== 'undefined' && window.location.protocol === 'file:';

async function initializeApiBase(): Promise<void> {
  if (apiBasePromise) return apiBasePromise;

  apiBasePromise = (async (): Promise<void> => {
    if (!isElectron) {
      return;
    }

    let attempts = 0;
    while (!window.electronAPI?.getBackendPort && attempts < 100) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      attempts++;
    }

    if (window.electronAPI?.getBackendPort) {
      try {
        const [port, token] = await Promise.all([
          window.electronAPI.getBackendPort(),
          window.electronAPI.getAuthToken().catch(() => ''),
        ]);
        API_BASE = `http://127.0.0.1:${port}/api`;
        authToken = token;

        if (!backendListenerRegistered) {
          backendListenerRegistered = true;
          window.electronAPI.onBackendEvent('backend:ready', (data) => {
            const payload = data as { port?: number } | undefined;
            if (payload?.port) {
              API_BASE = `http://127.0.0.1:${payload.port}/api`;
            }
          });
        }
      } catch (err) {
        console.error('Failed to get backend port:', err);
        API_BASE = 'http://127.0.0.1:3456/api';
      }
    } else {
      API_BASE = 'http://127.0.0.1:3456/api';
    }
  })();

  return apiBasePromise;
}

if (isElectron) {
  void initializeApiBase();
}

export interface RequestConfig extends RequestInit {
  timeoutMs?: number;
}

function isNetworkFailure(err: unknown): boolean {
  return err instanceof TypeError;
}

async function request<T>(endpoint: string, options: RequestConfig = {}): Promise<T> {
  await initializeApiBase();

  const method = (options.method ?? 'GET').toUpperCase();
  const isIdempotentGet = method === 'GET' || method === 'HEAD';
  const maxRetries = isIdempotentGet ? 2 : 0;
  const retryDelays = [300, 800];
  const timeoutMs = options.timeoutMs ?? 15_000;

  let lastError: unknown;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const url = `${API_BASE}${endpoint}`;
    const headers = new Headers(options.headers);
    if (!headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    if (authToken && !headers.has('X-CRM-Token')) {
      headers.set('X-CRM-Token', authToken);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    if (options.signal) {
      if (options.signal.aborted) {
        controller.abort();
      } else {
        options.signal.addEventListener('abort', () => controller.abort(), { once: true });
      }
    }

    try {
      const response = await fetch(url, {
        ...options,
        headers,
        signal: controller.signal,
      });

      if (!response.ok) {
        let errorMessage: string | undefined;
        try {
          const errorBody = (await response.json()) as { message?: string; error?: string };
          errorMessage = errorBody.message || errorBody.error;
        } catch {
          // Non-JSON error response
        }
        throw new Error(errorMessage ?? `HTTP ${response.status}`);
      }

      if (response.status === 204) {
        return undefined as T;
      }

      return (await response.json()) as T;
    } catch (err) {
      lastError = err;
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw new Error(`Request timed out (${endpoint})`);
      }
      if (attempt < maxRetries && isNetworkFailure(err)) {
        await new Promise((r) => setTimeout(r, retryDelays[attempt] ?? 500));
        // Refresh backend port in case backend restarted
        if (isElectron && window.electronAPI?.getBackendPort) {
          const newPort = await window.electronAPI.getBackendPort().catch(() => null);
          if (newPort) {
            API_BASE = `http://127.0.0.1:${newPort}/api`;
          }
        }
        continue;
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  throw lastError instanceof Error ? lastError : new Error('Request failed');
}

// ============ Customers ============

export async function getCustomers(): Promise<CustomerDto[]> {
  const res = await request<CustomerListResponseDto>('/customers');
  return res.customers;
}

export async function getCustomer(id: string): Promise<CustomerDto> {
  const res = await request<CustomerResponseDto>(`/customers/${encodeURIComponent(id)}`);
  return res.customer;
}

export async function createCustomer(data: CreateCustomerDto): Promise<CustomerDto> {
  const res = await request<CustomerResponseDto>('/customers', {
    method: 'POST',
    body: JSON.stringify(data),
  });
  return res.customer;
}

export async function updateCustomer(id: string, data: UpdateCustomerDto): Promise<CustomerDto> {
  const res = await request<CustomerResponseDto>(`/customers/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
  return res.customer;
}

export async function deleteCustomer(id: string): Promise<void> {
  await request<undefined>(`/customers/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

// ============ Business ============

export async function getBusiness(): Promise<BusinessDto | null> {
  const res = await request<BusinessResponseDto | { business: null }>('/business');
  return res.business;
}

export async function updateBusiness(data: UpdateBusinessDto): Promise<BusinessDto> {
  const res = await request<BusinessResponseDto>('/business', {
    method: 'PUT',
    body: JSON.stringify(data),
  });
  return res.business;
}

// ============ Settings ============

export async function getSettings(): Promise<SettingsDto> {
  const res = await request<SettingsResponseDto>('/settings');
  return res.settings;
}

export async function updateSettings(data: UpdateSettingsDto): Promise<SettingsDto> {
  const res = await request<SettingsResponseDto>('/settings', {
    method: 'PUT',
    body: JSON.stringify(data),
  });
  return res.settings;
}

export async function changeStoragePath(
  newPath: string,
  deleteOld: boolean = false
): Promise<ChangeStoragePathResponseDto> {
  return request<ChangeStoragePathResponseDto>('/settings/storage-path', {
    method: 'POST',
    body: JSON.stringify({ newPath, deleteOld }),
    timeoutMs: 60_000,
  });
}

export async function resetAllData(confirmationText: string): Promise<ResetDataResponseDto> {
  return request<ResetDataResponseDto>('/settings/reset', {
    method: 'POST',
    body: JSON.stringify({ confirmationText }),
    timeoutMs: 60_000,
  });
}

// ============ Documents ============

export async function getDocuments(type?: DocumentType): Promise<DocumentSummaryDto[]> {
  const query = type ? `?type=${encodeURIComponent(type)}` : '';
  const res = await request<DocumentListResponseDto>(`/documents${query}`);
  return res.documents;
}

export async function getOffers(): Promise<DocumentSummaryDto[]> {
  const res = await request<DocumentListResponseDto>('/documents/offers');
  return res.documents;
}

export async function getInvoices(): Promise<DocumentSummaryDto[]> {
  const res = await request<DocumentListResponseDto>('/documents/invoices');
  return res.documents;
}

export async function getDocument(id: string): Promise<DocumentDto> {
  const res = await request<DocumentResponseDto>(`/documents/${encodeURIComponent(id)}`);
  return res.document;
}

export async function createDocument(data: CreateDocumentDto): Promise<DocumentDto> {
  const res = await request<DocumentResponseDto>('/documents', {
    method: 'POST',
    body: JSON.stringify(data),
  });
  return res.document;
}

export async function updateDocument(id: string, data: UpdateDocumentDto): Promise<DocumentDto> {
  const res = await request<DocumentResponseDto>(`/documents/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
  return res.document;
}

export async function deleteDocument(id: string): Promise<void> {
  await request<undefined>(`/documents/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function convertOfferToInvoice(offerId: string): Promise<DocumentDto> {
  const res = await request<DocumentResponseDto>('/documents/convert-to-invoice', {
    method: 'POST',
    body: JSON.stringify({ offerId }),
  });
  return res.document;
}

// ============ Financial ============

export type DatePreset = NonNullable<FinancialOverviewParamsDto['preset']>;
export type FinancialOverviewParams = FinancialOverviewParamsDto;

export async function getFinancialOverview(
  params?: FinancialOverviewParamsDto
): Promise<FinancialOverviewDto> {
  const searchParams = new URLSearchParams();
  if (params?.year !== undefined) searchParams.set('year', String(params.year));
  if (params?.quarter !== undefined) searchParams.set('quarter', params.quarter);
  if (params?.preset !== undefined) searchParams.set('preset', params.preset);
  if (params?.startDate !== undefined) searchParams.set('startDate', params.startDate);
  if (params?.endDate !== undefined) searchParams.set('endDate', params.endDate);
  const query = searchParams.toString() ? `?${searchParams.toString()}` : '';
  const res = await request<FinancialOverviewResponseDto>(`/financial/overview${query}`);
  return res.overview;
}

// ============ Dashboard ============

export async function getDashboardStats(): Promise<DashboardStatsDto> {
  const res = await request<DashboardResponseDto>('/dashboard');
  return res.stats;
}

// ============ Products ============

export async function getProducts(): Promise<ProductDto[]> {
  const res = await request<ProductListResponseDto>('/products');
  return res.products;
}

export async function getProduct(id: string): Promise<ProductDto> {
  const res = await request<ProductResponseDto>(`/products/${encodeURIComponent(id)}`);
  return res.product;
}

export async function createProduct(data: CreateProductDto): Promise<ProductDto> {
  const res = await request<ProductResponseDto>('/products', {
    method: 'POST',
    body: JSON.stringify(data),
  });
  return res.product;
}

export async function updateProduct(id: string, data: UpdateProductDto): Promise<ProductDto> {
  const res = await request<ProductResponseDto>(`/products/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
  return res.product;
}

export async function deleteProduct(id: string): Promise<void> {
  await request<undefined>(`/products/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

// ============ Backup & Data Vault ============

export async function triggerBackup(): Promise<BackupResultDto> {
  return request<BackupResultDto>('/backup', { method: 'POST', timeoutMs: 60_000 });
}

export async function getBackupInfo(): Promise<BackupInfoDto> {
  return request<BackupInfoDto>('/backup');
}

export async function validateBackupPath(path: string): Promise<ValidatePathResultDto> {
  return request<ValidatePathResultDto>('/backup/validate-path', {
    method: 'POST',
    body: JSON.stringify({ path }),
  });
}

export async function getVaultStatus(): Promise<VaultStatusDto> {
  return request<VaultStatusDto>('/vault/status');
}

export async function dismissVaultRecoveryNotice(): Promise<void> {
  await request<{ success: boolean }>('/vault/dismiss-recovery-notice', { method: 'POST' });
}

export async function createVaultSnapshot(
  reason: VaultSnapshotReason = 'manual'
): Promise<VaultRunResultDto> {
  return request<VaultRunResultDto>('/vault/snapshot', {
    method: 'POST',
    body: JSON.stringify({ reason }),
    timeoutMs: 60_000,
  });
}

export async function verifyVault(snapshotId?: string): Promise<{ results: VaultVerifyResultDto[] }> {
  return request<{ results: VaultVerifyResultDto[] }>('/vault/verify', {
    method: 'POST',
    body: JSON.stringify(snapshotId ? { snapshotId } : {}),
    timeoutMs: 60_000,
  });
}

export async function restoreVaultSnapshot(
  snapshotId: string,
  passphrase?: string
): Promise<VaultRestoreResultDto> {
  return request<VaultRestoreResultDto>('/vault/restore', {
    method: 'POST',
    body: JSON.stringify({ snapshotId, passphrase }),
    timeoutMs: 60_000,
  });
}

export async function enableVaultEncryption(
  passphrase: string
): Promise<{ ok: boolean; error?: string }> {
  return request<{ ok: boolean; error?: string }>('/vault/encryption/enable', {
    method: 'POST',
    body: JSON.stringify({ passphrase }),
    timeoutMs: 60_000,
  });
}

export async function disableVaultEncryption(
  passphrase: string
): Promise<{ ok: boolean; error?: string }> {
  return request<{ ok: boolean; error?: string }>('/vault/encryption/disable', {
    method: 'POST',
    body: JSON.stringify({ passphrase }),
  });
}

export async function unlockVault(passphrase: string): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>('/vault/encryption/unlock', {
    method: 'POST',
    body: JSON.stringify({ passphrase }),
  });
}

export async function validateVaultMirrorPath(path: string): Promise<ValidatePathResultDto> {
  return request<ValidatePathResultDto>('/vault/validate-mirror-path', {
    method: 'POST',
    body: JSON.stringify({ path }),
  });
}

// ============ Local MCP Server ============

export async function getMcpStatus(): Promise<McpStatusDto> {
  return request<McpStatusDto>('/mcp/status');
}

export async function regenerateMcpToken(): Promise<McpStatusDto> {
  return request<McpStatusDto>('/mcp/regenerate-token', { method: 'POST' });
}
