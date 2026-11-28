import { useCustomerStore } from './customers';
import { useDocumentStore } from './documents';
import { useProductStore } from './products';
import { useSettingsStore } from './settings';

export function resetAllStores(): void {
  useCustomerStore().reset();
  useDocumentStore().reset();
  useProductStore().reset();
  useSettingsStore().reset();
}
