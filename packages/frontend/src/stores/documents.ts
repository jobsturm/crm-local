import { defineStore } from 'pinia';
import { ref, computed } from 'vue';
import type {
  DocumentDto,
  DocumentSummaryDto,
  CreateDocumentDto,
  UpdateDocumentDto,
  DocumentType,
} from '@crm-local/shared';
import * as api from '@/api/client';

export const useDocumentStore = defineStore('documents', () => {
  const documents = ref<DocumentSummaryDto[]>([]);
  const currentDocument = ref<DocumentDto | null>(null);
  const loading = ref(false);
  const error = ref<string | null>(null);
  let activeFetchSeq = 0;

  const offers = computed(() => documents.value.filter((d) => d.documentType === 'offer'));

  const invoices = computed(() => documents.value.filter((d) => d.documentType === 'invoice'));

  function toSummary(doc: DocumentDto): DocumentSummaryDto {
    return {
      id: doc.id,
      documentType: doc.documentType,
      documentNumber: doc.documentNumber,
      customerId: doc.customerId,
      customerName: doc.customer.name,
      total: doc.total,
      status: doc.status,
      createdAt: doc.createdAt,
      dueDate: doc.dueDate,
    };
  }

  async function fetchDocuments(type?: DocumentType): Promise<void> {
    loading.value = true;
    error.value = null;
    try {
      documents.value = await api.getDocuments(type);
    } catch (e) {
      error.value = e instanceof Error ? e.message : 'Failed to fetch documents';
      throw e;
    } finally {
      loading.value = false;
    }
  }

  async function fetchDocument(id: string): Promise<DocumentDto> {
    const seq = ++activeFetchSeq;
    loading.value = true;
    error.value = null;
    currentDocument.value = null;
    try {
      const doc = await api.getDocument(id);
      if (seq === activeFetchSeq) {
        currentDocument.value = doc;
      }
      return doc;
    } catch (e) {
      if (seq === activeFetchSeq) {
        error.value = e instanceof Error ? e.message : 'Failed to fetch document';
      }
      throw e;
    } finally {
      if (seq === activeFetchSeq) {
        loading.value = false;
      }
    }
  }

  async function createDocument(data: CreateDocumentDto): Promise<DocumentDto> {
    const doc = await api.createDocument(data);
    documents.value = [toSummary(doc), ...documents.value];
    // Refresh list in background; do not fail creation if list refresh throws
    void fetchDocuments().catch(() => undefined);
    return doc;
  }

  async function updateDocument(id: string, data: UpdateDocumentDto): Promise<DocumentDto> {
    const updated = await api.updateDocument(id, data);
    currentDocument.value = updated;
    const index = documents.value.findIndex((d) => d.id === id);
    if (index !== -1) {
      documents.value[index] = toSummary(updated);
    }
    return updated;
  }

  async function deleteDocument(id: string): Promise<void> {
    await api.deleteDocument(id);
    documents.value = documents.value.filter((d) => d.id !== id);
    if (currentDocument.value?.id === id) {
      currentDocument.value = null;
    }
  }

  async function convertToInvoice(offerId: string): Promise<DocumentDto> {
    const invoice = await api.convertOfferToInvoice(offerId);
    if (currentDocument.value?.id === offerId) {
      currentDocument.value = {
        ...currentDocument.value,
        status: 'accepted',
        convertedToInvoiceId: invoice.id,
      };
    }
    documents.value = [toSummary(invoice), ...documents.value];
    void fetchDocuments().catch(() => undefined);
    return invoice;
  }

  function reset(): void {
    activeFetchSeq++;
    documents.value = [];
    currentDocument.value = null;
    loading.value = false;
    error.value = null;
  }

  return {
    documents,
    currentDocument,
    loading,
    error,
    offers,
    invoices,
    fetchDocuments,
    fetchDocument,
    createDocument,
    updateDocument,
    deleteDocument,
    convertToInvoice,
    reset,
  };
});
