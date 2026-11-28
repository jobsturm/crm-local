import { ref, computed, type Ref, type ComputedRef } from 'vue';
import { useI18n } from 'vue-i18n';
import type { UpdateBusinessDto, UpdateSettingsDto, DocumentLabelsDto } from '@crm-local/shared';
import { useSettingsStore } from '@/stores/settings';
import { generatePreviewHTML, SAMPLE_BUSINESS } from '@/services/pdf-preview';
import type { SelectOption } from 'naive-ui';

// Field IDs for type-safe input element references
export const FieldId = {
  // Business Info
  BUSINESS_NAME: 'input-business-name',
  BUSINESS_EMAIL: 'input-business-email',
  BUSINESS_PHONE: 'input-business-phone',
  BUSINESS_STREET: 'input-business-address-street',
  BUSINESS_POSTAL_CODE: 'input-business-address-postalCode',
  BUSINESS_CITY: 'input-business-address-city',
  BUSINESS_TAX_ID: 'input-business-taxId',
  BUSINESS_COC: 'input-business-chamberOfCommerce',
  BUSINESS_IBAN: 'input-business-bankDetails-iban',
  // Document Settings
  SETTINGS_CURRENCY_SYMBOL: 'input-settings-currencySymbol',
  SETTINGS_TAX_RATE: 'input-settings-defaultTaxRate',
  SETTINGS_OFFER_PREFIX: 'input-settings-offerPrefix',
  SETTINGS_INVOICE_PREFIX: 'input-settings-invoicePrefix',
  SETTINGS_OFFER_FORMAT: 'input-settings-offerNumberFormat',
  SETTINGS_INVOICE_FORMAT: 'input-settings-invoiceNumberFormat',
  SETTINGS_INTRO_TEXT: 'input-settings-defaultIntroText',
  SETTINGS_NOTES_TEXT: 'input-settings-defaultNotesText',
  SETTINGS_FOOTER_TEXT: 'input-settings-defaultFooterText',
  // Labels - Quote
  LABEL_OFFER_TITLE: 'input-offerTitle',
  LABEL_OFFER_NUMBER: 'input-offerNumberLabel',
  LABEL_CUSTOMER_SECTION_OFFER: 'input-customerSectionTitleOffer',
  LABEL_QUESTIONS_TEXT_OFFER: 'input-questionsTextOffer',
  // Labels - Invoice
  LABEL_INVOICE_TITLE: 'input-invoiceTitle',
  LABEL_INVOICE_NUMBER: 'input-invoiceNumberLabel',
  LABEL_CUSTOMER_SECTION_INVOICE: 'input-customerSectionTitleInvoice',
  LABEL_QUESTIONS_TEXT_INVOICE: 'input-questionsTextInvoice',
  // Labels - Shared
  LABEL_DOCUMENT_DATE: 'input-documentDateLabel',
  LABEL_DUE_DATE: 'input-dueDateLabel',
  LABEL_INTRO_SECTION: 'input-introSectionLabel',
  LABEL_NOTES_SECTION: 'input-notesSectionLabel',
  LABEL_PAYMENT_TERMS_OFFER: 'input-paymentTermsTitleOffer',
  LABEL_PAYMENT_TERMS_INVOICE: 'input-paymentTermsTitleInvoice',
  LABEL_DESCRIPTION: 'input-descriptionLabel',
  LABEL_QUANTITY: 'input-quantityLabel',
  LABEL_UNIT_PRICE: 'input-unitPriceLabel',
  LABEL_AMOUNT: 'input-amountLabel',
  LABEL_SUBTOTAL: 'input-subtotalLabel',
  LABEL_TAX: 'input-taxLabel',
  LABEL_TOTAL: 'input-totalLabel',
  LABEL_THANK_YOU: 'input-thankYouText',
  // Labels - Company Details
  LABEL_TEL: 'input-telLabel',
  LABEL_EMAIL: 'input-emailLabel',
  LABEL_KVK: 'input-kvkLabel',
  LABEL_VAT_ID: 'input-vatIdLabel',
  LABEL_IBAN: 'input-ibanLabel',
} as const;

export interface FieldConfig {
  getValue: () => string;
  setValue: (v: string) => void;
  label: string;
  tab: string;
  inputId: string;
  isNumber?: boolean;
}

export interface UsePdfPreviewReturn {
  previewDocType: Ref<'offer' | 'invoice'>;
  previewDocTypeOptions: ComputedRef<SelectOption[]>;
  previewMode: Ref<'edit' | 'view'>;
  previewHTML: ComputedRef<string>;
  previewDataUrl: ComputedRef<string>;
  activeTab: Ref<string>;
  fieldInfo: ComputedRef<Record<string, FieldConfig>>;
  handleIframeMessage: (event: MessageEvent) => void;
}

export function usePdfPreview(
  businessForm: Ref<UpdateBusinessDto>,
  settingsForm: Ref<UpdateSettingsDto>,
  labelsForm: Ref<Partial<DocumentLabelsDto>>
): UsePdfPreviewReturn {
  const { t } = useI18n();
  const store = useSettingsStore();

  // Preview state
  const previewDocType = ref<'offer' | 'invoice'>('invoice');
  const previewMode = ref<'edit' | 'view'>('edit');
  const activeTab = ref('business');

  const previewDocTypeOptions = computed<SelectOption[]>(() => [
    { label: t('settings.preview.invoice'), value: 'invoice' },
    { label: t('settings.preview.offer'), value: 'offer' },
  ]);

  // Generate preview HTML
  const previewHTML = computed(() => {
    const business = store.business ?? SAMPLE_BUSINESS;

    return generatePreviewHTML({
      labels: labelsForm.value,
      documentType: previewDocType.value,
      business,
      currency: settingsForm.value.currency,
      currencySymbol: settingsForm.value.currencySymbol,
      defaultTaxRate: settingsForm.value.defaultTaxRate,
      defaultPaymentTermDays: settingsForm.value.defaultPaymentTermDays,
      defaultIntroText: settingsForm.value.defaultIntroText,
      defaultNotesText: settingsForm.value.defaultNotesText,
      defaultFooterText: settingsForm.value.defaultFooterText,
      offerPrefix: settingsForm.value.offerPrefix,
      invoicePrefix: settingsForm.value.invoicePrefix,
      // Document number format templates
      offerNumberFormat: settingsForm.value.offerNumberFormat,
      invoiceNumberFormat: settingsForm.value.invoiceNumberFormat,
      // Document number counters
      nextOfferNumber: settingsForm.value.nextOfferNumber,
      nextInvoiceNumber: settingsForm.value.nextInvoiceNumber,
      offerCountersByYear: settingsForm.value.offerCountersByYear,
      invoiceCountersByYear: settingsForm.value.invoiceCountersByYear,
      interactive: previewMode.value === 'edit',
    });
  });

  const previewDataUrl = computed(() => {
    return `data:text/html;charset=utf-8,${encodeURIComponent(previewHTML.value)}`;
  });

  // Field info mapping for all editable fields
  const fieldInfo = computed<Record<string, FieldConfig>>(() => ({
    // Business Info fields
    'business.name': {
      getValue: (): string => businessForm.value.name ?? '',
      setValue: (v: string): void => { businessForm.value.name = v; },
      label: 'Company Name',
      tab: 'business',
      inputId: FieldId.BUSINESS_NAME,
    },
    'business.email': {
      getValue: (): string => businessForm.value.email ?? '',
      setValue: (v: string): void => { businessForm.value.email = v; },
      label: 'Email',
      tab: 'business',
      inputId: FieldId.BUSINESS_EMAIL,
    },
    'business.phone': {
      getValue: (): string => businessForm.value.phone ?? '',
      setValue: (v: string): void => { businessForm.value.phone = v; },
      label: 'Phone',
      tab: 'business',
      inputId: FieldId.BUSINESS_PHONE,
    },
    'business.address.street': {
      getValue: (): string => businessForm.value.address?.street ?? '',
      setValue: (v: string): void => {
        if (businessForm.value.address) businessForm.value.address.street = v;
      },
      label: 'Street',
      tab: 'business',
      inputId: FieldId.BUSINESS_STREET,
    },
    'business.address.postalCode': {
      getValue: (): string => businessForm.value.address?.postalCode ?? '',
      setValue: (v: string): void => {
        if (businessForm.value.address) businessForm.value.address.postalCode = v;
      },
      label: 'Postal Code',
      tab: 'business',
      inputId: FieldId.BUSINESS_POSTAL_CODE,
    },
    'business.address.city': {
      getValue: (): string => businessForm.value.address?.city ?? '',
      setValue: (v: string): void => {
        if (businessForm.value.address) businessForm.value.address.city = v;
      },
      label: 'City',
      tab: 'business',
      inputId: FieldId.BUSINESS_CITY,
    },
    'business.taxId': {
      getValue: (): string => businessForm.value.taxId ?? '',
      setValue: (v: string): void => { businessForm.value.taxId = v; },
      label: 'Tax ID / VAT Number',
      tab: 'business',
      inputId: FieldId.BUSINESS_TAX_ID,
    },
    'business.chamberOfCommerce': {
      getValue: (): string => businessForm.value.chamberOfCommerce ?? '',
      setValue: (v: string): void => { businessForm.value.chamberOfCommerce = v; },
      label: 'Chamber of Commerce',
      tab: 'business',
      inputId: FieldId.BUSINESS_COC,
    },
    'business.bankDetails.iban': {
      getValue: (): string => businessForm.value.bankDetails?.iban ?? '',
      setValue: (v: string): void => {
        if (businessForm.value.bankDetails) businessForm.value.bankDetails.iban = v;
      },
      label: 'IBAN',
      tab: 'business',
      inputId: FieldId.BUSINESS_IBAN,
    },
    // Document Settings fields
    'settings.currencySymbol': {
      getValue: (): string => settingsForm.value.currencySymbol ?? '',
      setValue: (v: string): void => { settingsForm.value.currencySymbol = v; },
      label: 'Currency Symbol',
      tab: 'documents',
      inputId: FieldId.SETTINGS_CURRENCY_SYMBOL,
    },
    'settings.defaultTaxRate': {
      getValue: (): string => String(settingsForm.value.defaultTaxRate ?? 21),
      setValue: (v: string): void => {
        settingsForm.value.defaultTaxRate = parseFloat(v) || 21;
      },
      label: 'Default Tax Rate (%)',
      tab: 'documents',
      inputId: FieldId.SETTINGS_TAX_RATE,
      isNumber: true,
    },
    'settings.offerPrefix': {
      getValue: (): string => settingsForm.value.offerPrefix ?? '',
      setValue: (v: string): void => { settingsForm.value.offerPrefix = v; },
      label: 'Offer Number Prefix',
      tab: 'documents',
      inputId: FieldId.SETTINGS_OFFER_PREFIX,
    },
    'settings.invoicePrefix': {
      getValue: (): string => settingsForm.value.invoicePrefix ?? '',
      setValue: (v: string): void => { settingsForm.value.invoicePrefix = v; },
      label: 'Invoice Number Prefix',
      tab: 'documents',
      inputId: FieldId.SETTINGS_INVOICE_PREFIX,
    },
    'settings.offerNumberFormat': {
      getValue: (): string => settingsForm.value.offerNumberFormat ?? '',
      setValue: (): void => {}, // Read-only, user picks from dropdown
      label: 'Offer Number Format',
      tab: 'documents',
      inputId: FieldId.SETTINGS_OFFER_FORMAT,
    },
    'settings.invoiceNumberFormat': {
      getValue: (): string => settingsForm.value.invoiceNumberFormat ?? '',
      setValue: (): void => {}, // Read-only, user picks from dropdown
      label: 'Invoice Number Format',
      tab: 'documents',
      inputId: FieldId.SETTINGS_INVOICE_FORMAT,
    },
    'settings.defaultIntroText': {
      getValue: (): string => settingsForm.value.defaultIntroText ?? '',
      setValue: (v: string): void => { settingsForm.value.defaultIntroText = v; },
      label: 'Default Introduction Text',
      tab: 'documents',
      inputId: FieldId.SETTINGS_INTRO_TEXT,
    },
    'settings.defaultNotesText': {
      getValue: (): string => settingsForm.value.defaultNotesText ?? '',
      setValue: (v: string): void => { settingsForm.value.defaultNotesText = v; },
      label: 'Default Notes',
      tab: 'documents',
      inputId: FieldId.SETTINGS_NOTES_TEXT,
    },
    'settings.defaultFooterText': {
      getValue: (): string => settingsForm.value.defaultFooterText ?? '',
      setValue: (v: string): void => { settingsForm.value.defaultFooterText = v; },
      label: 'Default Footer Text',
      tab: 'documents',
      inputId: FieldId.SETTINGS_FOOTER_TEXT,
    },
    // PDF Labels
    offerTitle: {
      getValue: (): string => labelsForm.value.offerTitle ?? '',
      setValue: (v: string): void => { labelsForm.value.offerTitle = v; },
      label: 'Offer Title',
      tab: 'labels',
      inputId: FieldId.LABEL_OFFER_TITLE,
    },
    invoiceTitle: {
      getValue: (): string => labelsForm.value.invoiceTitle ?? '',
      setValue: (v: string): void => { labelsForm.value.invoiceTitle = v; },
      label: 'Invoice Title',
      tab: 'labels',
      inputId: FieldId.LABEL_INVOICE_TITLE,
    },
    offerNumberLabel: {
      getValue: (): string => labelsForm.value.offerNumberLabel ?? '',
      setValue: (v: string): void => { labelsForm.value.offerNumberLabel = v; },
      label: 'Offer Number Label',
      tab: 'labels',
      inputId: FieldId.LABEL_OFFER_NUMBER,
    },
    invoiceNumberLabel: {
      getValue: (): string => labelsForm.value.invoiceNumberLabel ?? '',
      setValue: (v: string): void => { labelsForm.value.invoiceNumberLabel = v; },
      label: 'Invoice Number Label',
      tab: 'labels',
      inputId: FieldId.LABEL_INVOICE_NUMBER,
    },
    documentDateLabel: {
      getValue: (): string => labelsForm.value.documentDateLabel ?? '',
      setValue: (v: string): void => { labelsForm.value.documentDateLabel = v; },
      label: 'Document Date Label',
      tab: 'labels',
      inputId: FieldId.LABEL_DOCUMENT_DATE,
    },
    dueDateLabel: {
      getValue: (): string => labelsForm.value.dueDateLabel ?? '',
      setValue: (v: string): void => { labelsForm.value.dueDateLabel = v; },
      label: 'Due Date Label',
      tab: 'labels',
      inputId: FieldId.LABEL_DUE_DATE,
    },
    customerSectionTitleOffer: {
      getValue: (): string => labelsForm.value.customerSectionTitleOffer ?? '',
      setValue: (v: string): void => { labelsForm.value.customerSectionTitleOffer = v; },
      label: 'Customer Section (Offer)',
      tab: 'labels',
      inputId: FieldId.LABEL_CUSTOMER_SECTION_OFFER,
    },
    customerSectionTitleInvoice: {
      getValue: (): string => labelsForm.value.customerSectionTitleInvoice ?? '',
      setValue: (v: string): void => { labelsForm.value.customerSectionTitleInvoice = v; },
      label: 'Customer Section (Invoice)',
      tab: 'labels',
      inputId: FieldId.LABEL_CUSTOMER_SECTION_INVOICE,
    },
    descriptionLabel: {
      getValue: (): string => labelsForm.value.descriptionLabel ?? '',
      setValue: (v: string): void => { labelsForm.value.descriptionLabel = v; },
      label: 'Description',
      tab: 'labels',
      inputId: FieldId.LABEL_DESCRIPTION,
    },
    quantityLabel: {
      getValue: (): string => labelsForm.value.quantityLabel ?? '',
      setValue: (v: string): void => { labelsForm.value.quantityLabel = v; },
      label: 'Quantity',
      tab: 'labels',
      inputId: FieldId.LABEL_QUANTITY,
    },
    unitPriceLabel: {
      getValue: (): string => labelsForm.value.unitPriceLabel ?? '',
      setValue: (v: string): void => { labelsForm.value.unitPriceLabel = v; },
      label: 'Unit Price',
      tab: 'labels',
      inputId: FieldId.LABEL_UNIT_PRICE,
    },
    amountLabel: {
      getValue: (): string => labelsForm.value.amountLabel ?? '',
      setValue: (v: string): void => { labelsForm.value.amountLabel = v; },
      label: 'Amount',
      tab: 'labels',
      inputId: FieldId.LABEL_AMOUNT,
    },
    subtotalLabel: {
      getValue: (): string => labelsForm.value.subtotalLabel ?? '',
      setValue: (v: string): void => { labelsForm.value.subtotalLabel = v; },
      label: 'Subtotal',
      tab: 'labels',
      inputId: FieldId.LABEL_SUBTOTAL,
    },
    taxLabel: {
      getValue: (): string => labelsForm.value.taxLabel ?? '',
      setValue: (v: string): void => { labelsForm.value.taxLabel = v; },
      label: 'Tax Label',
      tab: 'labels',
      inputId: FieldId.LABEL_TAX,
    },
    totalLabel: {
      getValue: (): string => labelsForm.value.totalLabel ?? '',
      setValue: (v: string): void => { labelsForm.value.totalLabel = v; },
      label: 'Total',
      tab: 'labels',
      inputId: FieldId.LABEL_TOTAL,
    },
    thankYouText: {
      getValue: (): string => labelsForm.value.thankYouText ?? '',
      setValue: (v: string): void => { labelsForm.value.thankYouText = v; },
      label: 'Thank You Text',
      tab: 'labels',
      inputId: FieldId.LABEL_THANK_YOU,
    },
    questionsTextOffer: {
      getValue: (): string => labelsForm.value.questionsTextOffer ?? '',
      setValue: (v: string): void => { labelsForm.value.questionsTextOffer = v; },
      label: 'Questions Text (Offer)',
      tab: 'labels',
      inputId: FieldId.LABEL_QUESTIONS_TEXT_OFFER,
    },
    questionsTextInvoice: {
      getValue: (): string => labelsForm.value.questionsTextInvoice ?? '',
      setValue: (v: string): void => { labelsForm.value.questionsTextInvoice = v; },
      label: 'Questions Text (Invoice)',
      tab: 'labels',
      inputId: FieldId.LABEL_QUESTIONS_TEXT_INVOICE,
    },
    telLabel: {
      getValue: (): string => labelsForm.value.telLabel ?? '',
      setValue: (v: string): void => { labelsForm.value.telLabel = v; },
      label: 'Phone Label',
      tab: 'labels',
      inputId: FieldId.LABEL_TEL,
    },
    emailLabel: {
      getValue: (): string => labelsForm.value.emailLabel ?? '',
      setValue: (v: string): void => { labelsForm.value.emailLabel = v; },
      label: 'Email Label',
      tab: 'labels',
      inputId: FieldId.LABEL_EMAIL,
    },
    kvkLabel: {
      getValue: (): string => labelsForm.value.kvkLabel ?? '',
      setValue: (v: string): void => { labelsForm.value.kvkLabel = v; },
      label: 'Chamber of Commerce Label',
      tab: 'labels',
      inputId: FieldId.LABEL_KVK,
    },
    vatIdLabel: {
      getValue: (): string => labelsForm.value.vatIdLabel ?? '',
      setValue: (v: string): void => { labelsForm.value.vatIdLabel = v; },
      label: 'VAT ID Label',
      tab: 'labels',
      inputId: FieldId.LABEL_VAT_ID,
    },
    ibanLabel: {
      getValue: (): string => labelsForm.value.ibanLabel ?? '',
      setValue: (v: string): void => { labelsForm.value.ibanLabel = v; },
      label: 'IBAN Label',
      tab: 'labels',
      inputId: FieldId.LABEL_IBAN,
    },
  }));

  // Handle postMessage from iframe
  function handleIframeMessage(event: MessageEvent): void {
    const data = event.data as { type?: unknown; field?: unknown } | null | undefined;
    if (data?.type === 'editLabel' && typeof data.field === 'string') {
      const field = data.field;
      const info = fieldInfo.value[field];
      if (info) {
        activeTab.value = info.tab;

        window.setTimeout(() => {
          const wrapper = document.getElementById(info.inputId);
          if (wrapper) {
            wrapper.scrollIntoView({ behavior: 'smooth', block: 'center' });

            const actualInput = wrapper.querySelector<HTMLInputElement | HTMLTextAreaElement>('input, textarea');
            if (actualInput) {
              actualInput.focus();
              actualInput.select();
            }

            wrapper.classList.add('highlight-input');
            window.setTimeout(() => wrapper.classList.remove('highlight-input'), 2000);
          }
        }, 150);
      }
    }
  }

  return {
    previewDocType,
    previewDocTypeOptions,
    previewMode,
    previewHTML,
    previewDataUrl,
    activeTab,
    fieldInfo,
    handleIframeMessage,
  };
}
