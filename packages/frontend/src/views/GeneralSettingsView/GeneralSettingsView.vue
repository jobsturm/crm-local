<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  NH1,
  NCard,
  NFormItem,
  NInput,
  NInputNumber,
  NButton,
  NSpace,
  NFlex,
  NSpin,
  NText,
  NAlert,
  NSwitch,
  NRadioGroup,
  NRadioButton,
  NIcon,
  NDivider,
  NTag,
  NCode,
  NProgress,
  NModal,
  NCheckbox,
  NList,
  NListItem,
  NThing,
  NEmpty,
  useMessage,
  useDialog,
} from 'naive-ui';
import {
  SunnyOutline,
  MoonOutline,
  DesktopOutline,
  RefreshOutline,
  DownloadOutline,
  TrashOutline,
  FolderOpenOutline,
  OpenOutline,
  ShieldCheckmarkOutline,
  LockClosedOutline,
  LockOpenOutline,
  CopyOutline,
} from '@vicons/ionicons5';
import FlagIcon from '@/components/icons/FlagIcon.vue';
import type {
  ThemePreference,
  LanguagePreference,
  VaultStatusDto,
  VaultSnapshotSummaryDto,
  McpStatusDto,
} from '@crm-local/shared';
import { useSettingsStore } from '@/stores/settings';
import { resetAllStores } from '@/stores/reset';
import { useTheme } from '@/composables/useTheme';
import { useAutoUpdate } from '@/composables/useAutoUpdate';
import * as api from '@/api/client';

const { t, locale } = useI18n();
const message = useMessage();
const dialog = useDialog();
const store = useSettingsStore();
const { themePreference, setThemePreference, resolvedTheme } = useTheme();
const {
  status: updateStatus,
  updateInfo,
  progress: updateProgress,
  error: updateError,
  currentVersion,
  isElectron: canAutoUpdate,
  isDownloading,
  isReadyToInstall,
  isMac,
  checkForUpdates,
  downloadUpdate,
  cancelDownload,
  installUpdate,
  revealUpdate,
  openUpdate,
} = useAutoUpdate();

const loading = ref(false);
const currentStoragePath = ref('');
const newStoragePath = ref('');
const deleteOldData = ref(false);
const changingStoragePath = ref(false);
const hasElectron = ref(false);

// Reset data state
const showResetModal = ref(false);
const resetConfirmationText = ref('');
const isResetting = ref(false);
const REQUIRED_CONFIRMATION = 'I want to reset';

// Data Vault state
const backupEnabled = ref(true);
const useCustomBackupPath = ref(false);
const customBackupPath = ref('');
const vaultMirrorEnabled = ref(false);
const vaultMirrorPath = ref('');
const vaultStatus = ref<VaultStatusDto | null>(null);
const isBackingUp = ref(false);
const isVerifyingVault = ref(false);
const backupValidationError = ref('');
const mirrorValidationError = ref('');
const verifyAlert = ref<{ type: 'success' | 'error'; text: string } | null>(null);

// Encryption modal state
const showEncryptionModal = ref(false);
const encryptionModalMode = ref<'enable' | 'disable' | 'unlock'>('enable');
const encryptionPassphrase = ref('');
const encryptionPassphraseConfirm = ref('');
const encryptionError = ref('');
const encryptionBusy = ref(false);

// Restore modal state
const showRestoreModal = ref(false);
const restoringSnapshot = ref<VaultSnapshotSummaryDto | null>(null);
const restorePassphrase = ref('');
const restoreError = ref('');
const isRestoring = ref(false);

// Local MCP Server state
const mcpStatus = ref<McpStatusDto | null>(null);
const mcpEnabled = ref(false);
const mcpPort = ref(3457);
const mcpBusy = ref(false);

const mcpConfigSnippet = computed(() => {
  const url = mcpStatus.value?.url ?? `http://127.0.0.1:${String(mcpPort.value)}/mcp`;
  const token = mcpStatus.value?.token ?? '';
  return JSON.stringify(
    {
      mcpServers: {
        'simpel-crm': {
          url,
          headers: {
            Authorization: `Bearer ${token}`,
          },
        },
      },
    },
    null,
    2
  );
});

async function loadMcpStatus(): Promise<void> {
  try {
    const status = await api.getMcpStatus();
    mcpStatus.value = status;
    mcpEnabled.value = status.enabled;
    mcpPort.value = status.port;
  } catch {
    // Non-fatal if MCP status cannot be fetched yet
  }
}

async function handleToggleMcp(enabled: boolean): Promise<void> {
  mcpBusy.value = true;
  try {
    await store.updateSettings({ mcpEnabled: enabled, mcpPort: mcpPort.value });
    await loadMcpStatus();
  } catch (e) {
    mcpEnabled.value = !enabled;
    message.error(e instanceof Error ? e.message : t('mcp.updateFailed'));
  } finally {
    mcpBusy.value = false;
  }
}

async function handleApplyMcpPort(): Promise<void> {
  mcpBusy.value = true;
  try {
    await store.updateSettings({ mcpPort: mcpPort.value });
    await loadMcpStatus();
    message.success(t('mcp.portUpdated'));
  } catch (e) {
    message.error(e instanceof Error ? e.message : t('mcp.updateFailed'));
  } finally {
    mcpBusy.value = false;
  }
}

async function handleRegenerateMcpToken(): Promise<void> {
  mcpBusy.value = true;
  try {
    mcpStatus.value = await api.regenerateMcpToken();
    message.success(t('mcp.tokenRegenerated'));
  } catch (e) {
    message.error(e instanceof Error ? e.message : t('mcp.updateFailed'));
  } finally {
    mcpBusy.value = false;
  }
}

async function handleCopyMcpConfig(): Promise<void> {
  try {
    await navigator.clipboard.writeText(mcpConfigSnippet.value);
    message.success(t('mcp.copied'));
  } catch {
    message.error(t('mcp.updateFailed'));
  }
}

const themeOptions = computed(() => [
  { value: 'light' as ThemePreference, label: t('generalSettings.theme.light'), icon: SunnyOutline },
  { value: 'dark' as ThemePreference, label: t('generalSettings.theme.dark'), icon: MoonOutline },
  { value: 'system' as ThemePreference, label: t('generalSettings.theme.system'), icon: DesktopOutline },
]);

function handleThemeChange(value: ThemePreference): void {
  void setThemePreference(value);
}

const languageOptions: Array<{ value: LanguagePreference; nativeLabel: string; flagCode: 'gb' | 'nl' }> = [
  { value: 'en-US', nativeLabel: 'English', flagCode: 'gb' as const },
  { value: 'nl-NL', nativeLabel: 'Nederlands', flagCode: 'nl' as const },
];

const currentLanguage = computed(() => (locale.value as LanguagePreference) || 'en-US');

async function handleLanguageChange(value: LanguagePreference): Promise<void> {
  const prev = locale.value;
  locale.value = value;
  try {
    await store.updateSettings({ language: value });
  } catch (e) {
    locale.value = prev;
    message.error(e instanceof Error ? e.message : t('generalSettings.reset.failed'));
  }
}

watch(
  () => store.settings?.language,
  (newLanguage) => {
    if (newLanguage && newLanguage !== locale.value) {
      locale.value = newLanguage;
    }
  },
  { immediate: true }
);

watch(
  () => store.settings,
  (s) => {
    if (s) {
      backupEnabled.value = s.backupEnabled !== false;
      useCustomBackupPath.value = s.useCustomBackupPath ?? false;
      customBackupPath.value = s.customBackupPath ?? '';
      vaultMirrorEnabled.value = s.vaultMirrorEnabled ?? false;
      vaultMirrorPath.value = s.vaultMirrorPath ?? '';
    }
  },
  { immediate: true }
);

async function browseForDirectory(): Promise<void> {
  if (!window.electronAPI?.selectDirectory) {
    message.warning(t('settings.storage.noBrowseSupport'));
    return;
  }

  try {
    const result = await window.electronAPI.selectDirectory({
      title: t('settings.storage.selectDirectoryTitle'),
      defaultPath: currentStoragePath.value,
    });

    if (!result.canceled && result.filePath) {
      newStoragePath.value = result.filePath;
    }
  } catch (e) {
    message.error(e instanceof Error ? e.message : t('settings.storage.browseFailed'));
  }
}

function handleChangeStoragePath(): void {
  if (!newStoragePath.value || newStoragePath.value === currentStoragePath.value) {
    message.warning(t('settings.storage.samePathWarning'));
    return;
  }

  dialog.warning({
    title: t('settings.storage.confirmTitle'),
    content: deleteOldData.value
      ? t('settings.storage.confirmMoveContent')
      : t('settings.storage.confirmCopyContent'),
    positiveText: t('confirm'),
    negativeText: t('cancel'),
    onPositiveClick: async () => {
      changingStoragePath.value = true;
      try {
        const result = await api.changeStoragePath(newStoragePath.value, deleteOldData.value);
        if (result.success) {
          currentStoragePath.value = result.storagePath;
          resetAllStores();
          await loadData();
          await loadVaultStatus();
          message.success(result.message ?? t('settings.storage.changed'));
        } else {
          message.error(result.message ?? t('settings.storage.changeFailed'));
        }
      } catch (e) {
        message.error(e instanceof Error ? e.message : t('settings.storage.changeFailed'));
      } finally {
        changingStoragePath.value = false;
      }
    },
  });
}

async function loadData(): Promise<void> {
  loading.value = true;
  try {
    await store.fetchSettings();
    if (store.settings) {
      currentStoragePath.value = store.settings.storagePath;
      newStoragePath.value = store.settings.storagePath;
    }
  } catch (e) {
    message.error(e instanceof Error ? e.message : t('generalSettings.reset.failed'));
  } finally {
    loading.value = false;
  }
}

function openResetModal(): void {
  resetConfirmationText.value = '';
  showResetModal.value = true;
}

async function handleResetData(): Promise<boolean> {
  if (resetConfirmationText.value !== REQUIRED_CONFIRMATION) {
    message.error(t('generalSettings.reset.invalidConfirmation'));
    return false;
  }

  isResetting.value = true;
  try {
    const result = await api.resetAllData(resetConfirmationText.value);
    if (result.success) {
      message.success(t('generalSettings.reset.success'));
      showResetModal.value = false;
      window.location.reload();
      return true;
    }
    message.error(result.message);
    return false;
  } catch (e) {
    message.error(e instanceof Error ? e.message : t('generalSettings.reset.failed'));
    return false;
  } finally {
    isResetting.value = false;
  }
}

async function loadVaultStatus(): Promise<void> {
  try {
    vaultStatus.value = await api.getVaultStatus();
  } catch (e) {
    console.error('Failed to load Vault status:', e);
  }
}

async function handleBackupNow(): Promise<void> {
  isBackingUp.value = true;
  verifyAlert.value = null;
  try {
    const result = await api.createVaultSnapshot('manual');
    if (result.success) {
      message.success(t('backup.nowSuccess'));
      if (result.mirrorWarning) {
        message.warning(result.mirrorWarning);
      }
      await loadVaultStatus();
    } else {
      message.error(result.error ?? t('backup.nowError'));
    }
  } catch (e) {
    message.error(e instanceof Error ? e.message : t('backup.nowError'));
  } finally {
    isBackingUp.value = false;
  }
}

async function handleVerifyVault(snapshotId?: string): Promise<void> {
  isVerifyingVault.value = true;
  verifyAlert.value = null;
  try {
    const res = await api.verifyVault(snapshotId);
    if (res.results.length === 0) {
      verifyAlert.value = { type: 'success', text: t('vault.verifyEmpty') };
      return;
    }
    const failed = res.results.filter((r) => !r.valid);
    if (failed.length === 0) {
      verifyAlert.value = {
        type: 'success',
        text: t('vault.verifySuccess', { count: res.results.length }),
      };
    } else {
      verifyAlert.value = {
        type: 'error',
        text: `${t('vault.verifyFailed', { failed: failed.length })} (${failed[0]?.errors.join(', ') ?? ''})`,
      };
    }
  } catch (e) {
    message.error(e instanceof Error ? e.message : t('backup.nowError'));
  } finally {
    isVerifyingVault.value = false;
  }
}

async function handleBackupEnabledChange(value: boolean): Promise<void> {
  backupEnabled.value = value;
  try {
    await store.updateSettings({ backupEnabled: value });
  } catch (e) {
    backupEnabled.value = !value;
    message.error(e instanceof Error ? e.message : t('backup.nowError'));
  }
}

async function handleUseCustomPathChange(value: boolean): Promise<void> {
  if (!value) {
    const prevPath = customBackupPath.value;
    useCustomBackupPath.value = false;
    customBackupPath.value = '';
    backupValidationError.value = '';
    try {
      await store.updateSettings({ useCustomBackupPath: false, customBackupPath: undefined });
      await loadVaultStatus();
    } catch (e) {
      useCustomBackupPath.value = true;
      customBackupPath.value = prevPath;
      message.error(e instanceof Error ? e.message : t('backup.errorNotWritable'));
    }
    return;
  }
  useCustomBackupPath.value = true;
}

async function handleCustomPathSave(): Promise<void> {
  if (!customBackupPath.value.trim()) {
    backupValidationError.value = t('backup.errorNotWritable');
    return;
  }

  backupValidationError.value = '';
  try {
    const result = await api.validateBackupPath(customBackupPath.value);
    if (!result.ok) {
      backupValidationError.value =
        result.error === 'inside-storage'
          ? t('backup.errorInsideStorage')
          : t('backup.errorNotWritable');
      return;
    }

    await store.updateSettings({
      useCustomBackupPath: true,
      customBackupPath: customBackupPath.value,
    });
    await loadVaultStatus();
    message.success(t('backup.pathSaved'));
  } catch (e) {
    message.error(e instanceof Error ? e.message : t('backup.errorNotWritable'));
  }
}

async function browseForBackupDirectory(): Promise<void> {
  if (!window.electronAPI?.selectDirectory) return;

  try {
    const result = await window.electronAPI.selectDirectory({
      title: t('backup.choosePath'),
      defaultPath: customBackupPath.value || vaultStatus.value?.vaultPath || undefined,
    });

    if (!result.canceled && result.filePath) {
      customBackupPath.value = result.filePath;
      await handleCustomPathSave();
    }
  } catch (e) {
    message.error(e instanceof Error ? e.message : t('backup.errorNotWritable'));
  }
}

async function handleMirrorEnabledChange(value: boolean): Promise<void> {
  if (!value) {
    const prevPath = vaultMirrorPath.value;
    vaultMirrorEnabled.value = false;
    mirrorValidationError.value = '';
    try {
      await store.updateSettings({ vaultMirrorEnabled: false });
      await loadVaultStatus();
    } catch (e) {
      vaultMirrorEnabled.value = true;
      vaultMirrorPath.value = prevPath;
      message.error(e instanceof Error ? e.message : t('backup.errorNotWritable'));
    }
    return;
  }
  vaultMirrorEnabled.value = true;
}

async function handleMirrorPathSave(): Promise<void> {
  if (!vaultMirrorPath.value.trim()) {
    mirrorValidationError.value = t('backup.errorNotWritable');
    return;
  }

  mirrorValidationError.value = '';
  try {
    const result = await api.validateVaultMirrorPath(vaultMirrorPath.value);
    if (!result.ok) {
      if (result.error === 'inside-storage') {
        mirrorValidationError.value = t('backup.errorInsideStorage');
      } else if (result.error === 'same-as-vault') {
        mirrorValidationError.value = t('backup.errorSameAsVault');
      } else {
        mirrorValidationError.value = t('backup.errorNotWritable');
      }
      return;
    }

    await store.updateSettings({
      vaultMirrorEnabled: true,
      vaultMirrorPath: vaultMirrorPath.value,
    });
    await loadVaultStatus();
    message.success(t('vault.mirrorSaved'));
  } catch (e) {
    message.error(e instanceof Error ? e.message : t('backup.errorNotWritable'));
  }
}

async function browseForMirrorDirectory(): Promise<void> {
  if (!window.electronAPI?.selectDirectory) return;

  try {
    const result = await window.electronAPI.selectDirectory({
      title: t('backup.choosePath'),
      defaultPath: vaultMirrorPath.value || undefined,
    });

    if (!result.canceled && result.filePath) {
      vaultMirrorPath.value = result.filePath;
      await handleMirrorPathSave();
    }
  } catch (e) {
    message.error(e instanceof Error ? e.message : t('backup.errorNotWritable'));
  }
}

async function openVaultFolder(): Promise<void> {
  if (!window.electronAPI?.openFolder || !vaultStatus.value?.vaultPath) return;
  const res = await window.electronAPI.openFolder(vaultStatus.value.vaultPath);
  if (!res.success && res.error) {
    message.error(res.error);
  }
}

function openEncryptionDialog(mode: 'enable' | 'disable' | 'unlock'): void {
  encryptionModalMode.value = mode;
  encryptionPassphrase.value = '';
  encryptionPassphraseConfirm.value = '';
  encryptionError.value = '';
  showEncryptionModal.value = true;
}

async function submitEncryptionModal(): Promise<boolean> {
  encryptionError.value = '';
  if (encryptionPassphrase.value.length < 8 && encryptionModalMode.value === 'enable') {
    encryptionError.value = t('vault.passphraseTooShort');
    return false;
  }
  if (
    encryptionModalMode.value === 'enable' &&
    encryptionPassphrase.value !== encryptionPassphraseConfirm.value
  ) {
    encryptionError.value = t('vault.passphraseMismatch');
    return false;
  }

  encryptionBusy.value = true;
  try {
    if (encryptionModalMode.value === 'enable') {
      const res = await api.enableVaultEncryption(encryptionPassphrase.value);
      if (!res.ok) {
        encryptionError.value = res.error ?? t('vault.invalidPassphrase');
        return false;
      }
      await window.electronAPI?.saveVaultPassphrase(encryptionPassphrase.value);
      message.success(t('vault.encryptionEnabledSuccess'));
    } else if (encryptionModalMode.value === 'disable') {
      const res = await api.disableVaultEncryption(encryptionPassphrase.value);
      if (!res.ok) {
        encryptionError.value = t('vault.invalidPassphrase');
        return false;
      }
      await window.electronAPI?.clearVaultPassphrase();
      message.success(t('vault.encryptionDisabledSuccess'));
    } else {
      const res = await api.unlockVault(encryptionPassphrase.value);
      if (!res.ok) {
        encryptionError.value = t('vault.invalidPassphrase');
        return false;
      }
      await window.electronAPI?.saveVaultPassphrase(encryptionPassphrase.value);
      message.success(t('vault.unlockedSuccess'));
    }

    await store.fetchSettings();
    await loadVaultStatus();
    showEncryptionModal.value = false;
    return true;
  } catch (e) {
    encryptionError.value = e instanceof Error ? e.message : t('vault.invalidPassphrase');
    return false;
  } finally {
    encryptionBusy.value = false;
  }
}

function openRestoreDialog(snapshot: VaultSnapshotSummaryDto): void {
  restoringSnapshot.value = snapshot;
  restorePassphrase.value = '';
  restoreError.value = '';
  showRestoreModal.value = true;
}

async function confirmRestoreSnapshot(): Promise<boolean> {
  if (!restoringSnapshot.value) return false;
  restoreError.value = '';
  isRestoring.value = true;
  try {
    const res = await api.restoreVaultSnapshot(
      restoringSnapshot.value.id,
      restorePassphrase.value || undefined
    );
    if (!res.success) {
      restoreError.value =
        res.errorCode === 'INVALID_PASSPHRASE'
          ? t('vault.invalidPassphrase')
          : res.error ?? t('vault.restoreFailed');
      return false;
    }

    resetAllStores();
    await loadData();
    await loadVaultStatus();
    showRestoreModal.value = false;
    message.success(t('vault.restoreSuccess'));
    return true;
  } catch (e) {
    restoreError.value = e instanceof Error ? e.message : t('vault.restoreFailed');
    return false;
  } finally {
    isRestoring.value = false;
  }
}

function formatLastBackup(timestamp: number | null | undefined): string {
  if (!timestamp) return t('backup.never');
  return new Date(timestamp).toLocaleString();
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function confirmAndInstallUpdate(): void {
  dialog.info({
    title: t('update.installConfirmTitle'),
    content: t('update.installConfirmContent', { version: updateInfo.value?.version ?? '' }),
    positiveText: t('update.installNow'),
    negativeText: t('cancel'),
    onPositiveClick: () => {
      void installUpdate();
    },
  });
}

onMounted(() => {
  void loadData();
  void loadVaultStatus();
  void loadMcpStatus();
  hasElectron.value = !!window.electronAPI;
});
</script>

<template>
  <NSpace vertical :size="16">
    <NH1>{{ t('generalSettings.title') }}</NH1>

    <NSpin :show="loading">
      <!-- Theme & Language Card -->
      <NCard :title="t('generalSettings.theme.title')">
        <NSpace vertical :size="16">
          <NText depth="3">{{ t('generalSettings.theme.description') }}</NText>

          <NRadioGroup :value="themePreference" @update:value="handleThemeChange">
            <NSpace :size="12">
              <NRadioButton
                v-for="option in themeOptions"
                :key="option.value"
                :value="option.value"
              >
                <NSpace align="center" :size="8">
                  <NIcon :component="option.icon" :size="18" />
                  <span>{{ option.label }}</span>
                </NSpace>
              </NRadioButton>
            </NSpace>
          </NRadioGroup>

          <NText v-if="themePreference === 'system'" depth="3">
            {{ t('generalSettings.theme.currentlyUsing', { theme: resolvedTheme === 'dark' ? t('generalSettings.theme.dark') : t('generalSettings.theme.light') }) }}
          </NText>

          <NDivider />

          <NText strong>{{ t('generalSettings.language.title') }}</NText>
          <NText depth="3">{{ t('generalSettings.language.description') }}</NText>

          <NRadioGroup :value="currentLanguage" @update:value="handleLanguageChange">
            <NSpace :size="12">
              <NRadioButton
                v-for="option in languageOptions"
                :key="option.value"
                :value="option.value"
              >
                <NSpace align="center" :size="8">
                  <FlagIcon :code="option.flagCode" :size="20" />
                  <span>{{ option.nativeLabel }}</span>
                </NSpace>
              </NRadioButton>
            </NSpace>
          </NRadioGroup>
        </NSpace>
      </NCard>

      <NDivider />

      <!-- Storage Card -->
      <NCard :title="t('settings.storage.infoTitle')">
        <NSpace vertical :size="16">
          <NAlert type="info">
            {{ t('settings.storage.infoDescription') }}
          </NAlert>

          <NFormItem :label="t('settings.storage.currentPath')">
            <NInput :value="currentStoragePath" readonly />
          </NFormItem>

          <NFormItem :label="t('settings.storage.newPath')">
            <NFlex :size="8">
              <NInput
                v-model:value="newStoragePath"
                :placeholder="t('settings.storage.newPathPlaceholder')"
              />
              <NButton v-if="hasElectron" @click="browseForDirectory">
                {{ t('settings.storage.browse') }}
              </NButton>
            </NFlex>
          </NFormItem>

          <NSpace align="center">
            <NSwitch v-model:value="deleteOldData" />
            <NText>{{ t('settings.storage.deleteOldData') }}</NText>
          </NSpace>

          <NAlert v-if="deleteOldData" type="warning">
            {{ t('settings.storage.deleteWarning') }}
          </NAlert>

          <NSpace justify="end">
            <NButton
              type="primary"
              :loading="changingStoragePath"
              :disabled="!newStoragePath || newStoragePath === currentStoragePath"
              @click="handleChangeStoragePath"
            >
              {{ t('settings.storage.changeButton') }}
            </NButton>
          </NSpace>
        </NSpace>
      </NCard>

      <NDivider />

      <!-- Data Vault Card -->
      <NCard :title="t('backup.title')">
        <NSpace vertical :size="16">
          <NFlex justify="space-between" align="center">
            <NSpace align="center" :size="8">
              <NText>{{ t('backup.enable') }}</NText>
              <NTag
                v-if="vaultStatus?.encryptionEnabled"
                size="small"
                :type="vaultStatus.encryptionUnlocked ? 'success' : 'warning'"
              >
                <template #icon>
                  <NIcon :component="vaultStatus.encryptionUnlocked ? LockOpenOutline : LockClosedOutline" />
                </template>
                {{ vaultStatus.encryptionUnlocked ? t('vault.unlockedBadge') : t('vault.lockedBadge') }}
              </NTag>
              <NTag v-else size="small" type="info">
                {{ t('vault.encryptionDisabled') }}
              </NTag>
            </NSpace>
            <NSwitch :value="backupEnabled" @update:value="handleBackupEnabledChange" />
          </NFlex>

          <NFlex justify="space-between" align="center" wrap>
            <NSpace vertical :size="4">
              <NText>
                {{ t('backup.lastBackup') }}: {{ formatLastBackup(vaultStatus?.lastBackupTimestamp) }}
              </NText>
              <NText depth="3">
                {{ t('backup.count', { n: vaultStatus?.snapshotCount ?? 0, size: formatBytes(vaultStatus?.totalBytes ?? 0) }) }}
              </NText>
              <NText v-if="vaultStatus?.vaultPath" depth="3">
                {{ t('vault.location') }}: {{ vaultStatus.vaultPath }}
              </NText>
            </NSpace>

            <NSpace :size="8" wrap>
              <NButton
                v-if="hasElectron && vaultStatus?.vaultPath"
                @click="openVaultFolder"
              >
                <template #icon>
                  <NIcon :component="FolderOpenOutline" />
                </template>
                {{ t('vault.openFolder') }}
              </NButton>
              <NButton
                :loading="isVerifyingVault"
                :disabled="isVerifyingVault"
                @click="() => handleVerifyVault()"
              >
                <template #icon>
                  <NIcon :component="ShieldCheckmarkOutline" />
                </template>
                {{ t('vault.verifyAll') }}
              </NButton>
              <NButton
                type="primary"
                :loading="isBackingUp"
                :disabled="isBackingUp"
                @click="handleBackupNow"
              >
                {{ t('backup.now') }}
              </NButton>
            </NSpace>
          </NFlex>

          <NAlert v-if="verifyAlert" :type="verifyAlert.type" closable @close="verifyAlert = null">
            {{ verifyAlert.text }}
          </NAlert>

          <NAlert v-if="vaultStatus?.mirrorWarning" type="warning">
            {{ vaultStatus.mirrorWarning }}
          </NAlert>

          <NDivider />

          <!-- Custom Vault Folder -->
          <NCheckbox
            :checked="useCustomBackupPath"
            @update:checked="handleUseCustomPathChange"
          >
            {{ t('backup.useCustomPath') }}
          </NCheckbox>

          <NSpace v-if="useCustomBackupPath" vertical :size="8">
            <NFlex :size="8">
              <NInput
                v-model:value="customBackupPath"
                :placeholder="vaultStatus?.vaultPath ?? ''"
              />
              <NButton v-if="hasElectron" @click="browseForBackupDirectory">
                {{ t('backup.choosePath') }}
              </NButton>
              <NButton type="primary" @click="handleCustomPathSave">
                {{ t('backup.savePath') }}
              </NButton>
            </NFlex>
            <NAlert v-if="backupValidationError" type="error" :bordered="false">
              {{ backupValidationError }}
            </NAlert>
          </NSpace>

          <!-- Secondary Mirror Folder -->
          <NCheckbox
            :checked="vaultMirrorEnabled"
            @update:checked="handleMirrorEnabledChange"
          >
            {{ t('vault.mirrorEnable') }}
          </NCheckbox>

          <NSpace v-if="vaultMirrorEnabled" vertical :size="8">
            <NFlex :size="8">
              <NInput
                v-model:value="vaultMirrorPath"
                :placeholder="t('backup.choosePath')"
              />
              <NButton v-if="hasElectron" @click="browseForMirrorDirectory">
                {{ t('backup.choosePath') }}
              </NButton>
              <NButton type="primary" @click="handleMirrorPathSave">
                {{ t('vault.mirrorSave') }}
              </NButton>
            </NFlex>
            <NAlert v-if="mirrorValidationError" type="error" :bordered="false">
              {{ mirrorValidationError }}
            </NAlert>
          </NSpace>

          <NDivider />

          <!-- Encryption Controls -->
          <NFlex justify="space-between" align="center">
            <NText strong>{{ t('vault.encryptionTitle') }}</NText>
            <NSpace :size="8">
              <NButton
                v-if="vaultStatus?.encryptionEnabled && !vaultStatus.encryptionUnlocked"
                type="warning"
                @click="openEncryptionDialog('unlock')"
              >
                {{ t('vault.unlockVault') }}
              </NButton>
              <NButton
                v-if="!vaultStatus?.encryptionEnabled"
                @click="openEncryptionDialog('enable')"
              >
                {{ t('vault.enableEncryption') }}
              </NButton>
              <NButton
                v-else
                @click="openEncryptionDialog('disable')"
              >
                {{ t('vault.disableEncryption') }}
              </NButton>
            </NSpace>
          </NFlex>

          <NDivider />

          <!-- Snapshot History -->
          <NText strong>{{ t('vault.snapshotsTitle') }}</NText>
          <NList v-if="vaultStatus && vaultStatus.snapshots.length > 0" bordered>
            <NListItem v-for="snap in vaultStatus.snapshots.slice(0, 10)" :key="snap.id">
              <NThing :title="new Date(snap.createdAt).toLocaleString()">
                <template #header-extra>
                  <NSpace :size="6">
                    <NTag size="small" type="info">
                      {{ t(`vault.reason.${snap.reason}`) }}
                    </NTag>
                    <NTag v-if="snap.encrypted" size="small" type="warning">
                      {{ t('vault.encryptionEnabled') }}
                    </NTag>
                    <NTag size="small">
                      {{ formatBytes(snap.stats.totalBytes) }}
                    </NTag>
                  </NSpace>
                </template>
                <template #description>
                  <NText depth="3">
                    {{
                      t('vault.statsLine', {
                        customers: snap.stats.customers,
                        products: snap.stats.products,
                        invoices: snap.stats.invoices,
                        offers: snap.stats.offers,
                      })
                    }}
                  </NText>
                </template>
              </NThing>
              <template #suffix>
                <NSpace :size="8">
                  <NButton size="small" @click="() => handleVerifyVault(snap.id)">
                    {{ t('vault.verifyOne') }}
                  </NButton>
                  <NButton size="small" type="warning" @click="() => openRestoreDialog(snap)">
                    {{ t('vault.restore') }}
                  </NButton>
                </NSpace>
              </template>
            </NListItem>
          </NList>
          <NEmpty v-else :description="t('vault.noSnapshots')" />

          <NText depth="3" tag="small">
            {{ t('backup.description') }}
          </NText>
        </NSpace>
      </NCard>

      <NDivider />

      <!-- About Card -->
      <NCard :title="t('generalSettings.about.title')">
        <NSpace vertical :size="16">
          <NFlex justify="space-between" align="center">
            <NSpace align="center" :size="12">
              <NText strong>Simpel CRM</NText>
              <NTag size="small" type="info">v{{ currentVersion }}</NTag>
            </NSpace>

            <NSpace :size="8">
              <NButton
                v-if="canAutoUpdate && updateStatus !== 'downloading'"
                :loading="updateStatus === 'checking'"
                :disabled="updateStatus === 'checking'"
                @click="checkForUpdates"
              >
                <template #icon>
                  <NIcon :component="RefreshOutline" />
                </template>
                {{ t('generalSettings.about.checkUpdates') }}
              </NButton>

              <NButton
                v-if="updateStatus === 'available'"
                type="primary"
                @click="downloadUpdate"
              >
                <template #icon>
                  <NIcon :component="DownloadOutline" />
                </template>
                {{ t('generalSettings.about.download', { version: updateInfo?.version }) }}
              </NButton>

              <NButton
                v-if="isDownloading"
                @click="cancelDownload"
              >
                {{ t('update.cancelDownload') }}
              </NButton>

              <template v-if="isReadyToInstall && isMac">
                <NButton type="success" @click="openUpdate">
                  <template #icon>
                    <NIcon :component="OpenOutline" />
                  </template>
                  {{ t('update.openInstaller') }}
                </NButton>
                <NButton @click="revealUpdate">
                  <template #icon>
                    <NIcon :component="FolderOpenOutline" />
                  </template>
                  {{ t('update.showInFinder') }}
                </NButton>
              </template>
              <NButton
                v-else-if="isReadyToInstall"
                type="success"
                @click="confirmAndInstallUpdate"
              >
                {{ t('generalSettings.about.installRestart') }}
              </NButton>
            </NSpace>
          </NFlex>

          <NSpace v-if="isDownloading && updateProgress" vertical :size="4">
            <NText depth="3">{{ t('generalSettings.about.downloading') }}</NText>
            <NProgress
              type="line"
              :percentage="Math.round(updateProgress.percent)"
              :indicator-placement="'inside'"
              processing
            />
          </NSpace>

          <NAlert v-if="updateStatus === 'not-available'" type="success" :bordered="false">
            {{ t('generalSettings.about.upToDate') }}
          </NAlert>

          <NAlert v-if="updateError" type="error" :bordered="false">
            {{ updateError }}
          </NAlert>

          <NAlert v-if="!canAutoUpdate" type="info" :bordered="false">
            {{ t('generalSettings.about.browserMode') }}
          </NAlert>

          <NDivider />

          <NText depth="3" tag="small">
            {{ t('generalSettings.about.description') }}
          </NText>
        </NSpace>
      </NCard>

      <NDivider />

      <!-- Local MCP Server Card -->
      <NCard :title="t('mcp.title')">
        <template #header-extra>
          <NTag :type="mcpStatus?.running ? 'success' : 'default'" size="small">
            {{ mcpStatus?.running ? t('mcp.statusRunning') : t('mcp.statusStopped') }}
          </NTag>
        </template>

        <NSpace vertical :size="16">
          <NText depth="3">{{ t('mcp.description') }}</NText>

          <NFlex justify="space-between" align="center">
            <NText strong>{{ t('mcp.enable') }}</NText>
            <NSwitch
              :value="mcpEnabled"
              :loading="mcpBusy"
              @update:value="handleToggleMcp"
            />
          </NFlex>

          <NAlert v-if="mcpStatus?.error" type="error">
            {{ mcpStatus.error }}
          </NAlert>

          <NSpace v-if="mcpEnabled" vertical :size="12">
            <NFormItem :label="t('mcp.port')" :show-feedback="false">
              <NSpace align="center">
                <NInputNumber
                  v-model:value="mcpPort"
                  :min="1024"
                  :max="65535"
                  :disabled="mcpBusy"
                />
                <NButton
                  secondary
                  :loading="mcpBusy"
                  :disabled="mcpPort === mcpStatus?.port"
                  @click="handleApplyMcpPort"
                >
                  {{ t('mcp.applyPort') }}
                </NButton>
              </NSpace>
            </NFormItem>

            <NFormItem :label="t('mcp.endpoint')" :show-feedback="false">
              <NInput :value="mcpStatus?.url ?? ''" readonly />
            </NFormItem>

            <NFormItem :label="t('mcp.token')" :show-feedback="false">
              <NSpace align="center">
                <NInput
                  :value="mcpStatus?.token ?? ''"
                  type="password"
                  show-password-on="click"
                  readonly
                />
                <NButton secondary :loading="mcpBusy" @click="handleRegenerateMcpToken">
                  <template #icon>
                    <NIcon :component="RefreshOutline" />
                  </template>
                  {{ t('mcp.regenerateToken') }}
                </NButton>
              </NSpace>
            </NFormItem>

            <NFormItem :label="t('mcp.configSnippet')" :show-feedback="false">
              <NSpace vertical :size="8">
                <NCode :code="mcpConfigSnippet" language="json" word-wrap />
                <NButton secondary size="small" @click="handleCopyMcpConfig">
                  <template #icon>
                    <NIcon :component="CopyOutline" />
                  </template>
                  {{ t('mcp.copyConfig') }}
                </NButton>
              </NSpace>
            </NFormItem>

            <NText v-if="mcpStatus?.tools.length" depth="3" tag="small">
              {{ t('mcp.toolsSummary', { count: mcpStatus.tools.length, tools: mcpStatus.tools.join(', ') }) }}
            </NText>

            <NAlert type="info" :bordered="false">
              {{ t('mcp.securityNote') }}
            </NAlert>
          </NSpace>
        </NSpace>
      </NCard>

      <NDivider />

      <!-- Danger Zone Card -->
      <NCard :title="t('generalSettings.reset.title')">
        <NSpace vertical :size="16">
          <NAlert type="error">
            {{ t('generalSettings.reset.warning') }}
          </NAlert>

          <NSpace justify="end">
            <NButton type="error" @click="openResetModal">
              <template #icon>
                <NIcon :component="TrashOutline" />
              </template>
              {{ t('generalSettings.reset.button') }}
            </NButton>
          </NSpace>
        </NSpace>
      </NCard>
    </NSpin>

    <!-- Reset Confirmation Modal -->
    <NModal
      v-model:show="showResetModal"
      preset="dialog"
      :title="t('generalSettings.reset.modalTitle')"
      :positive-text="t('generalSettings.reset.confirm')"
      :negative-text="t('cancel')"
      :positive-button-props="{ type: 'error', disabled: resetConfirmationText !== REQUIRED_CONFIRMATION, loading: isResetting }"
      @positive-click="handleResetData"
    >
      <NSpace vertical :size="16">
        <NText>{{ t('generalSettings.reset.modalDescription') }}</NText>
        <NAlert type="warning">
          {{ t('generalSettings.reset.modalWarning') }}
        </NAlert>
        <NFormItem :label="t('generalSettings.reset.typeToConfirm', { text: REQUIRED_CONFIRMATION })">
          <NInput
            v-model:value="resetConfirmationText"
            :placeholder="REQUIRED_CONFIRMATION"
            :status="resetConfirmationText && resetConfirmationText !== REQUIRED_CONFIRMATION ? 'error' : undefined"
          />
        </NFormItem>
      </NSpace>
    </NModal>

    <!-- Encryption Modal -->
    <NModal
      v-model:show="showEncryptionModal"
      preset="dialog"
      :title="t('vault.encryptionTitle')"
      :positive-text="t('confirm')"
      :negative-text="t('cancel')"
      :positive-button-props="{ type: 'primary', loading: encryptionBusy }"
      @positive-click="submitEncryptionModal"
    >
      <NSpace vertical :size="12">
        <NAlert v-if="encryptionModalMode === 'enable'" type="warning">
          {{ t('vault.passphraseWarning') }}
        </NAlert>
        <NFormItem :label="t('vault.passphraseLabel')">
          <NInput
            v-model:value="encryptionPassphrase"
            type="password"
            show-password-on="click"
          />
        </NFormItem>
        <NFormItem
          v-if="encryptionModalMode === 'enable'"
          :label="t('vault.passphraseConfirmLabel')"
        >
          <NInput
            v-model:value="encryptionPassphraseConfirm"
            type="password"
            show-password-on="click"
          />
        </NFormItem>
        <NAlert v-if="encryptionError" type="error" :bordered="false">
          {{ encryptionError }}
        </NAlert>
      </NSpace>
    </NModal>

    <!-- Restore Snapshot Modal -->
    <NModal
      v-model:show="showRestoreModal"
      preset="dialog"
      :title="t('vault.restoreTitle')"
      :positive-text="t('vault.restore')"
      :negative-text="t('cancel')"
      :positive-button-props="{ type: 'warning', loading: isRestoring }"
      @positive-click="confirmRestoreSnapshot"
    >
      <NSpace vertical :size="12">
        <NText>
          {{
            t('vault.restoreConfirm', {
              date: restoringSnapshot ? new Date(restoringSnapshot.createdAt).toLocaleString() : '',
            })
          }}
        </NText>
        <NFormItem
          v-if="restoringSnapshot?.encrypted && !vaultStatus?.encryptionUnlocked"
          :label="t('vault.restorePassphrasePrompt')"
        >
          <NInput
            v-model:value="restorePassphrase"
            type="password"
            show-password-on="click"
          />
        </NFormItem>
        <NAlert v-if="restoreError" type="error" :bordered="false">
          {{ restoreError }}
        </NAlert>
      </NSpace>
    </NModal>
  </NSpace>
</template>
