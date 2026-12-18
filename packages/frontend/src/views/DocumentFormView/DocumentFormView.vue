<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue';
import { useRoute, useRouter, onBeforeRouteLeave } from 'vue-router';
import { useI18n } from 'vue-i18n';
import {
  NCard,
  NForm,
  NFormItem,
  NInput,
  NInputNumber,
  NSelect,
  NButton,
  NSpace,
  NFlex,
  NCheckbox,
  NSpin,
  NText,
  NDivider,
  NGrid,
  NGridItem,
  NAutoComplete,
  NAlert,
  useMessage,
  useDialog,
  type FormInst,
  type FormRules,
  type SelectOption,
  type AutoCompleteOption,
} from 'naive-ui';
import { ArrowBackOutline, AddOutline, TrashOutline } from '@vicons/ionicons5';
import type { CreateDocumentDto, DocumentType } from '@crm-local/shared';
import { formatDocumentNumber, buildDocumentNumberVariables, calculateTax } from '@crm-local/shared';
import { useDocumentStore } from '@/stores/documents';
import { useCustomerStore } from '@/stores/customers';
import { useSettingsStore } from '@/stores/settings';
import { useProductStore } from '@/stores/products';

const route = useRoute();
const router = useRouter();
const { t } = useI18n();
const message = useMessage();
const dialog = useDialog();
const isDirty = ref(false);
const skipDirtyGuard = ref(false);

const documentStore = useDocumentStore();
const customerStore = useCustomerStore();
const settingsStore = useSettingsStore();
const productStore = useProductStore();

// Product catalog hint - dismissible and persistent
const PRODUCT_HINT_DISMISSED_KEY = 'crm-product-hint-dismissed';
const productHintDismissed = ref(localStorage.getItem(PRODUCT_HINT_DISMISSED_KEY) === 'true');

const showProductHint = computed(() => {
  return !productHintDismissed.value && productStore.products.length === 0;
});

function dismissProductHint() {
  productHintDismissed.value = true;
  localStorage.setItem(PRODUCT_HINT_DISMISSED_KEY, 'true');
}

const formRef = ref<FormInst | null>(null);
const loading = ref(false);
const isEdit = computed(() => !!route.params.id);
const documentId = computed(() => route.params.id as string | undefined);

interface FormItem {
  description: string;
  quantity: number;
  unitPrice: number;
}

interface FormData {
  documentType: DocumentType;
  customerId: string | null;
  documentTitle: string;
  documentNumber: string; // Editable for drafts
  items: FormItem[];
  paymentTermDays: number;
  taxRate: number;
  introText: string;
  notesText: string;
  footerText: string;
}

const formValue = ref<FormData>({
  documentType: 'offer',
  customerId: null,
  documentTitle: '',
  documentNumber: '', // Empty = auto-generate
  items: [{ description: '', quantity: 1, unitPrice: 0 }],
  paymentTermDays: 14,
  taxRate: 21,
  introText: '',
  notesText: '',
  footerText: '',
});

// Track whether Titel & Documentnummer are linked (persisted in settings, defaults to true)
const isTitleLinked = ref(true);

function handleToggleTitleLink(checked: boolean): void {
  isTitleLinked.value = checked;
  void settingsStore.updateSettings({ linkTitleToDocumentNumber: checked }).catch(() => undefined);
}

// Compute the base document title label ("Offerte" / "Factuur" / "Quote" / "Invoice")
const baseDocumentTitle = computed(() => {
  const labels = settingsStore.settings?.labels;
  if (!labels) return '';
  return formValue.value.documentType === 'offer' ? labels.offerTitle : labels.invoiceTitle;
});

// Compute the linked title "{Type} {Documentnummer}"
const linkedDocumentTitle = computed(() => {
  const base = baseDocumentTitle.value;
  if (!base) return '';
  const effectiveNumber = formValue.value.documentNumber.trim() || documentNumberPlaceholder.value;
  if (!effectiveNumber || effectiveNumber === t('documentForm.documentNumberPlaceholder')) {
    return base;
  }
  return `${base} ${effectiveNumber}`;
});

// Track the original document for edit mode
const originalDocument = ref<{ documentNumber: string; status: string } | null>(null);

// Whether we can edit the document number (only for new docs or drafts)
const canEditDocumentNumber = computed(() => {
  if (!isEdit.value) return true; // New document
  return originalDocument.value?.status === 'draft';
});

// Compute the placeholder showing what will be auto-generated
const documentNumberPlaceholder = computed(() => {
  if (isEdit.value) {
    // When editing, show the current number (can't be empty)
    return originalDocument.value?.documentNumber ?? '';
  }
  
  // When creating, show what will be auto-generated
  const settings = settingsStore.settings;
  if (!settings) return t('documentForm.documentNumberPlaceholder');
  
  const isOffer = formValue.value.documentType === 'offer';
  const format = isOffer ? settings.offerNumberFormat : settings.invoiceNumberFormat;
  const prefix = isOffer ? settings.offerPrefix : settings.invoicePrefix;
  const globalCounter = isOffer ? settings.nextOfferNumber : settings.nextInvoiceNumber;
  const yearCounters = isOffer ? settings.offerCountersByYear : settings.invoiceCountersByYear;
  const currentYear = new Date().getFullYear().toString();
  const yearCounter = yearCounters?.[currentYear] ?? 1;
  
  if (!format) return t('documentForm.documentNumberPlaceholder');
  
  const variables = buildDocumentNumberVariables(prefix ?? '', globalCounter ?? 1, yearCounter);
  return formatDocumentNumber(format, variables);
});

const rules = computed<FormRules>(() => {
  const baseRules: FormRules = {
    customerId: { required: true, message: t('documentForm.selectCustomer') },
    items: {
      type: 'array',
      required: true,
      min: 1,
      message: t('documentForm.itemRequired'),
    },
  };
  
  // Document number is required when editing (can't leave it empty)
  if (isEdit.value) {
    baseRules.documentNumber = { required: true, message: t('documentForm.documentNumberRequired') };
  }
  
  return baseRules;
});

const documentTypeOptions = computed<SelectOption[]>(() => [
  { label: t('documentForm.offer'), value: 'offer' },
  { label: t('documentForm.invoice'), value: 'invoice' },
]);

const customerOptions = computed<SelectOption[]>(() =>
  customerStore.customers.map((c) => ({
    label: c.company ? `${c.name} (${c.company})` : c.name,
    value: c.id,
  }))
);

const subtotal = computed(() =>
  formValue.value.items.reduce((sum, item) => sum + item.quantity * item.unitPrice, 0)
);

const taxCalc = computed(() => calculateTax(subtotal.value, formValue.value.taxRate));
const taxAmount = computed(() => taxCalc.value.taxAmount);
const total = computed(() => taxCalc.value.total);

function formatCurrency(amount: number): string {
  return new Intl.NumberFormat('nl-NL', {
    style: 'currency',
    currency: 'EUR',
  }).format(amount);
}

function addItem() {
  formValue.value.items.push({ description: '', quantity: 1, unitPrice: 0 });
}

function removeItem(index: number) {
  if (formValue.value.items.length > 1) {
    formValue.value.items.splice(index, 1);
  }
}

// Product autocomplete - search anywhere in description
function getProductOptions(query: string): AutoCompleteOption[] {
  if (!query) {
    // Show all products when no query
    return productStore.products.map((p) => ({
      label: `${p.description} (${settingsStore.settings?.currencySymbol ?? '€'}${p.defaultPrice.toFixed(2)})`,
      value: p.id,
    }));
  }
  const lowerQuery = query.toLowerCase();
  return productStore.products
    .filter((p) => p.description.toLowerCase().includes(lowerQuery))
    .map((p) => ({
      label: `${p.description} (${settingsStore.settings?.currencySymbol ?? '€'}${p.defaultPrice.toFixed(2)})`,
      value: p.id,
    }));
}

// When user selects a product from autocomplete, fill description AND price
function handleProductSelect(productId: string, itemIndex: number) {
  const product = productStore.getProductById(productId);
  const targetItem = formValue.value.items[itemIndex];
  if (product && targetItem) {
    targetItem.description = product.description;
    targetItem.unitPrice = product.defaultPrice;
  }
}

async function handleSubmit() {
  if (loading.value) return;
  loading.value = true;
  try {
    await formRef.value?.validate();

    if (!formValue.value.customerId) {
      message.error(t('documentForm.selectCustomer'));
      return;
    }

    const data: CreateDocumentDto = {
      documentType: formValue.value.documentType,
      customerId: formValue.value.customerId,
      // If linked and documentNumber is auto-generated, let backend build "{Type} {generatedNumber}"
      documentTitle:
        !isEdit.value && isTitleLinked.value && !formValue.value.documentNumber.trim()
          ? undefined
          : formValue.value.documentTitle || undefined,
      // Only include custom document number if user provided one
      documentNumber: formValue.value.documentNumber?.trim() || undefined,
      items: formValue.value.items.map((item) => ({
        description: item.description,
        quantity: item.quantity ?? 0,
        unitPrice: item.unitPrice ?? 0,
      })),
      paymentTermDays: formValue.value.paymentTermDays ?? 0,
      taxRate: formValue.value.taxRate ?? 0,
      introText: formValue.value.introText || undefined,
      notesText: formValue.value.notesText || undefined,
      footerText: formValue.value.footerText || undefined,
    };

    if (isEdit.value && documentId.value) {
      const updated = await documentStore.updateDocument(documentId.value, {
        ...data,
        // For updates, only send documentNumber if it changed
        documentNumber: formValue.value.documentNumber !== originalDocument.value?.documentNumber
          ? formValue.value.documentNumber?.trim()
          : undefined,
      });
      if (originalDocument.value) {
        originalDocument.value.documentNumber = updated.documentNumber;
      }
      isDirty.value = false;
      message.success(t('documentForm.updated'));
    } else {
      const doc = await documentStore.createDocument(data);
      isDirty.value = false;
      skipDirtyGuard.value = true;
      message.success(t('documentForm.created', { number: doc.documentNumber }));
      void router.push(`/documents/${doc.id}`);
    }
  } catch (e) {
    message.error(e instanceof Error ? e.message : t('documentForm.saveFailed'));
  } finally {
    loading.value = false;
  }
}

// Keep documentTitle synced when linked, or update default title when switching type
watch(
  [() => formValue.value.documentType, () => formValue.value.documentNumber, isTitleLinked, linkedDocumentTitle],
  ([type, , linked, computedLinkedTitle]) => {
    if (loading.value) return;
    const labels = settingsStore.settings?.labels;
    if (!labels) return;
    if (linked) {
      formValue.value.documentTitle = computedLinkedTitle;
      return;
    }
    const current = formValue.value.documentTitle?.trim();
    if (!current || current === labels.offerTitle || current === labels.invoiceTitle) {
      formValue.value.documentTitle = type === 'offer' ? labels.offerTitle : labels.invoiceTitle;
    }
  }
);

async function loadData() {
  loading.value = true;
  try {
    await Promise.all([
      customerStore.fetchCustomers(),
      settingsStore.fetchSettings(),
      productStore.fetchProducts(),
    ]);

    // Set defaults from settings
    if (settingsStore.settings) {
      const defaultLink = settingsStore.settings.linkTitleToDocumentNumber ?? true;
      isTitleLinked.value = defaultLink;
      formValue.value.paymentTermDays = settingsStore.settings.defaultPaymentTermDays;
      formValue.value.taxRate = settingsStore.settings.defaultTaxRate;
      formValue.value.documentTitle = defaultLink
        ? linkedDocumentTitle.value
        : settingsStore.settings.labels.offerTitle;
      formValue.value.introText = settingsStore.settings.defaultIntroText ?? '';
      formValue.value.notesText = settingsStore.settings.defaultNotesText ?? '';
      formValue.value.footerText = settingsStore.settings.defaultFooterText ?? '';
    }

    // If editing, load document
    if (isEdit.value && documentId.value) {
      const doc = await documentStore.fetchDocument(documentId.value);
      // Store original for comparison
      originalDocument.value = {
        documentNumber: doc.documentNumber,
        status: doc.status,
      };
      const labels = settingsStore.settings?.labels;
      const expectedBase = labels
        ? doc.documentType === 'offer'
          ? labels.offerTitle
          : labels.invoiceTitle
        : '';
      const expectedLinked = expectedBase ? `${expectedBase} ${doc.documentNumber}` : '';
      isTitleLinked.value =
        (settingsStore.settings?.linkTitleToDocumentNumber ?? true) &&
        Boolean(expectedLinked) &&
        doc.documentTitle === expectedLinked;
      formValue.value = {
        documentType: doc.documentType,
        customerId: doc.customerId,
        documentTitle: doc.documentTitle,
        documentNumber: doc.documentNumber,
        items: doc.items.map((item) => ({
          description: item.description,
          quantity: item.quantity,
          unitPrice: item.unitPrice,
        })),
        paymentTermDays: doc.paymentTermDays,
        taxRate: doc.taxRate,
        introText: doc.introText ?? '',
        notesText: doc.notesText ?? '',
        footerText: doc.footerText ?? '',
      };
    }
    isDirty.value = false;
  } finally {
    loading.value = false;
  }
}

watch(
  formValue,
  () => {
    if (!loading.value) {
      isDirty.value = true;
    }
  },
  { deep: true }
);

onBeforeRouteLeave(() => {
  if (!isDirty.value || skipDirtyGuard.value) {
    return true;
  }
  return new Promise<boolean>((resolveLeave) => {
    dialog.warning({
      title: t('app.unsavedChangesTitle'),
      content: t('app.unsavedChangesContent'),
      positiveText: t('app.leavePage'),
      negativeText: t('cancel'),
      onPositiveClick: () => resolveLeave(true),
      onNegativeClick: () => resolveLeave(false),
      onClose: () => resolveLeave(false),
    });
  });
});

onMounted(loadData);
</script>

<template>
  <NSpace vertical :size="24">
    <NSpace align="center" :size="16">
      <NButton quaternary circle @click="router.push('/documents')">
        <template #icon>
          <ArrowBackOutline />
        </template>
      </NButton>
      <NText tag="h1" strong style="font-size: 24px; margin: 0">
        {{ isEdit ? t('documentForm.editTitle') : t('documentForm.title') }}
      </NText>
    </NSpace>

    <NSpin :show="loading">
      <NForm ref="formRef" :model="formValue" :rules="rules" label-placement="top">
        <NGrid :cols="2" :x-gap="24">
          <!-- Left Column -->
          <NGridItem>
            <NCard :title="t('documentForm.documentDetails')">
              <NSpace vertical :size="0">
                <NFormItem :label="t('documentForm.documentType')" path="documentType">
                  <NSelect
                    v-model:value="formValue.documentType"
                    :options="documentTypeOptions"
                    :disabled="isEdit"
                  />
                </NFormItem>

                <NFormItem :label="t('documentForm.documentTitle')" path="documentTitle">
                  <NInput
                    v-model:value="formValue.documentTitle"
                    :placeholder="t('documentForm.documentTitlePlaceholder')"
                    :disabled="isTitleLinked"
                  />
                </NFormItem>

                <NFormItem :label="t('documentForm.documentNumber')" path="documentNumber">
                  <NFlex align="center" :size="12" :wrap="false">
                    <NInput
                      v-model:value="formValue.documentNumber"
                      :placeholder="documentNumberPlaceholder"
                      :disabled="!canEditDocumentNumber"
                    />
                    <NCheckbox
                      :checked="isTitleLinked"
                      @update:checked="handleToggleTitleLink"
                    >
                      {{ t('documentForm.sameAsTitle') }}
                    </NCheckbox>
                  </NFlex>
                </NFormItem>

                <NFormItem :label="t('documentForm.customer')" path="customerId">
                  <NSelect
                    v-model:value="formValue.customerId"
                    :options="customerOptions"
                    :placeholder="t('documentForm.selectCustomer')"
                    filterable
                  />
                </NFormItem>

                <NGrid :cols="2" :x-gap="12">
                  <NGridItem>
                    <NFormItem :label="t('documentForm.paymentTermDays')" path="paymentTermDays">
                      <NInputNumber v-model:value="formValue.paymentTermDays" :min="0" :max="365" />
                    </NFormItem>
                  </NGridItem>
                  <NGridItem>
                    <NFormItem :label="t('documentForm.taxRate')" path="taxRate">
                      <NInputNumber v-model:value="formValue.taxRate" :min="0" :max="100" />
                    </NFormItem>
                  </NGridItem>
                </NGrid>
              </NSpace>
            </NCard>

            <NCard :title="t('documentForm.notes')" style="margin-top: 24px">
              <NSpace vertical :size="0">
                <NFormItem :label="t('documentForm.introText')" path="introText">
                  <NInput
                    v-model:value="formValue.introText"
                    type="textarea"
                    :rows="2"
                    :placeholder="t('documentForm.introTextPlaceholder')"
                  />
                </NFormItem>

                <NFormItem :label="t('documentForm.notesText')" path="notesText">
                  <NInput
                    v-model:value="formValue.notesText"
                    type="textarea"
                    :rows="2"
                    :placeholder="t('documentForm.notesTextPlaceholder')"
                  />
                </NFormItem>

                <NFormItem :label="t('documentForm.footerText')" path="footerText">
                  <NInput
                    v-model:value="formValue.footerText"
                    type="textarea"
                    :rows="2"
                    :placeholder="t('documentForm.footerTextPlaceholder')"
                  />
                </NFormItem>
              </NSpace>
            </NCard>
          </NGridItem>

          <!-- Right Column -->
          <NGridItem>
            <NCard :title="t('documentForm.items')">
              <NSpace vertical :size="16">
                <NAlert
                  v-if="showProductHint"
                  type="info"
                  closable
                  @close="dismissProductHint"
                >
                  {{ t('documentForm.productHint') }}
                  <RouterLink to="/products">{{ t('documentForm.productHintLink') }}</RouterLink>
                </NAlert>

                <NSpace v-for="(item, index) in formValue.items" :key="index" vertical :size="8">
                  <!-- Row 1: Description with autocomplete from product catalog -->
                  <NAutoComplete
                    v-model:value="item.description"
                    :options="getProductOptions(item.description)"
                    :placeholder="t('documentForm.description')"
                    :get-show="() => true"
                    @select="(id: string) => handleProductSelect(id, index)"
                  />
                  <!-- Row 2: Qty, Price, Delete -->
                  <NSpace :size="8" :wrap="false">
                    <NInputNumber
                      v-model:value="item.quantity"
                      :min="1"
                      :placeholder="t('documentForm.quantity')"
                      style="width: 100px"
                    />
                    <NInputNumber
                      v-model:value="item.unitPrice"
                      :min="0"
                      :precision="2"
                      :placeholder="t('documentForm.unitPrice')"
                      style="flex: 1; min-width: 120px"
                    >
                      <template #prefix>€</template>
                    </NInputNumber>
                    <NButton
                      quaternary
                      circle
                      type="error"
                      :disabled="formValue.items.length <= 1"
                      @click="removeItem(index)"
                    >
                      <template #icon>
                        <TrashOutline />
                      </template>
                    </NButton>
                  </NSpace>
                </NSpace>

                <NButton dashed block @click="addItem">
                  <template #icon>
                    <AddOutline />
                  </template>
                  {{ t('documentForm.addItem') }}
                </NButton>

                <NDivider />

                <NSpace vertical :size="8" align="end">
                  <NSpace justify="space-between" style="width: 200px">
                    <NText>{{ t('documentForm.subtotal') }}:</NText>
                    <NText>{{ formatCurrency(subtotal) }}</NText>
                  </NSpace>
                  <NSpace justify="space-between" style="width: 200px">
                    <NText>{{ t('documentForm.vat') }} ({{ formValue.taxRate }}%):</NText>
                    <NText>{{ formatCurrency(taxAmount) }}</NText>
                  </NSpace>
                  <NSpace justify="space-between" style="width: 200px">
                    <NText strong>{{ t('documentForm.total') }}:</NText>
                    <NText strong>{{ formatCurrency(total) }}</NText>
                  </NSpace>
                </NSpace>
              </NSpace>
            </NCard>

            <NSpace justify="end" style="margin-top: 24px">
              <NButton @click="router.push('/documents')">{{ t('cancel') }}</NButton>
              <NButton type="primary" :loading="loading" @click="handleSubmit">
                {{ isEdit ? t('documentForm.update') : t('documentForm.create') }}
              </NButton>
            </NSpace>
          </NGridItem>
        </NGrid>
      </NForm>
    </NSpin>
  </NSpace>
</template>
