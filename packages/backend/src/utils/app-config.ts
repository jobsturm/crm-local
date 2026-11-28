/**
 * App Config Utility
 *
 * Persists user-configured storagePath (and optional vaultPath) to CRM_CONFIG_PATH
 * so storage path migrations survive application restarts.
 */

import { safeReadJsonFile, writeJsonFile } from '@crm-local/shared/utils';

export interface PersistedAppConfig {
  storagePath?: string;
  vaultPath?: string;
  encryptedVaultPassphrase?: string;
}

export async function readPersistedAppConfig(
  configPath: string | undefined = process.env.CRM_CONFIG_PATH
): Promise<PersistedAppConfig> {
  if (!configPath) return {};
  const result = await safeReadJsonFile<PersistedAppConfig>(configPath);
  if (!result.success || typeof result.data !== 'object') {
    return {};
  }
  return result.data;
}

export async function updatePersistedAppConfig(
  patch: Partial<PersistedAppConfig>,
  configPath: string | undefined = process.env.CRM_CONFIG_PATH
): Promise<void> {
  if (!configPath) return;
  const current = await readPersistedAppConfig(configPath);
  await writeJsonFile(configPath, { ...current, ...patch });
}
