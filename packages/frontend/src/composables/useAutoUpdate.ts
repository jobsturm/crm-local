/**
 * Auto-Update Composable (Singleton State)
 *
 * Shares state across UpdateNotification and GeneralSettingsView,
 * syncs initial state from main process via getUpdaterState(), and properly
 * unsubscribes IPC listeners.
 */

import { ref, onMounted, computed, type ComputedRef } from 'vue';

export interface UpdateInfo {
  version: string;
  releaseNotes?: string;
  releaseDate?: string;
}

export interface UpdateProgress {
  percent: number;
  bytesPerSecond: number;
  transferred: number;
  total: number;
}

export type UpdateStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'not-available'
  | 'downloading'
  | 'downloaded'
  | 'error';

function getElectronAPI(): ElectronAPI | undefined {
  return typeof window !== 'undefined' ? window.electronAPI : undefined;
}

// Singleton shared state across all components
const status = ref<UpdateStatus>('idle');
const updateInfo = ref<UpdateInfo | null>(null);
const progress = ref<UpdateProgress | null>(null);
const error = ref<string | null>(null);
const currentVersion = ref<string>('1.4.0');
const downloadedFilePath = ref<string | null>(null);
const sha512Verified = ref<boolean>(false);
let listenersInitialized = false;

function applySnapshot(snapshot: ElectronUpdaterStateSnapshot): void {
  if (typeof snapshot !== 'object') return;
  status.value = snapshot.status;
  updateInfo.value = snapshot.updateInfo;
  progress.value = snapshot.progress;
  error.value = snapshot.error;
  downloadedFilePath.value = snapshot.downloadedFilePath;
  sha512Verified.value = snapshot.sha512Verified;
}

function ensureListeners(): void {
  if (listenersInitialized) return;
  const api = getElectronAPI();
  if (!api) return;
  listenersInitialized = true;

  api.onUpdaterEvent('updater:checking', () => {
    status.value = 'checking';
    error.value = null;
  });

  api.onUpdaterEvent('updater:available', (data) => {
    const info = data as UpdateInfo | undefined;
    if (!info?.version) return;
    status.value = 'available';
    error.value = null;
    updateInfo.value = info;
  });

  api.onUpdaterEvent('updater:not-available', () => {
    status.value = 'not-available';
    error.value = null;
  });

  api.onUpdaterEvent('updater:progress', (data) => {
    const prog = data as UpdateProgress | undefined;
    if (!prog) return;
    status.value = 'downloading';
    progress.value = prog;
  });

  api.onUpdaterEvent('updater:downloaded', (data) => {
    const info = data as { version?: string; filePath?: string; sha512Verified?: boolean } | undefined;
    status.value = 'downloaded';
    if (info?.version) {
      updateInfo.value = { ...updateInfo.value, version: info.version };
    }
    downloadedFilePath.value = info?.filePath ?? null;
    sha512Verified.value = Boolean(info?.sha512Verified);
    progress.value = null;
  });

  api.onUpdaterEvent('updater:error', (data) => {
    const err = data as { message?: string } | undefined;
    status.value = 'error';
    progress.value = null;
    error.value = err?.message ?? 'Update failed';
  });
}

export function useAutoUpdate(): {
  status: typeof status;
  updateInfo: typeof updateInfo;
  progress: typeof progress;
  error: typeof error;
  currentVersion: typeof currentVersion;
  downloadedFilePath: typeof downloadedFilePath;
  sha512Verified: typeof sha512Verified;
  isElectron: ComputedRef<boolean>;
  hasUpdate: ComputedRef<boolean>;
  isDownloading: ComputedRef<boolean>;
  isReadyToInstall: ComputedRef<boolean>;
  isMac: ComputedRef<boolean>;
  checkForUpdates: () => Promise<void>;
  downloadUpdate: () => Promise<void>;
  revealUpdate: () => Promise<void>;
  openUpdate: () => Promise<void>;
  cancelDownload: () => Promise<void>;
  installUpdate: () => Promise<void>;
  dismissUpdate: () => void;
} {
  const isElectron = computed(() => !!getElectronAPI());
  const hasUpdate = computed(() => status.value === 'available' || status.value === 'downloaded');
  const isDownloading = computed(() => status.value === 'downloading');
  const isReadyToInstall = computed(() => status.value === 'downloaded');
  const isMac = computed(() => getElectronAPI()?.platform === 'darwin');

  onMounted(async () => {
    const api = getElectronAPI();
    if (!api) return;

    ensureListeners();

    try {
      const [ver, snapshot] = await Promise.all([
        api.getVersion(),
        api.getUpdaterState().catch(() => null),
      ]);
      currentVersion.value = ver;
      if (snapshot) {
        applySnapshot(snapshot);
      }
    } catch {
      // Ignore version/state init failure
    }
  });

  async function checkForUpdates(): Promise<void> {
    const api = getElectronAPI();
    if (!api) return;

    status.value = 'checking';
    error.value = null;

    try {
      const result = await api.checkForUpdates();
      if (!result.success) {
        if (result.error) {
          error.value = result.error;
          status.value = 'error';
        } else {
          status.value = 'not-available';
        }
      }
    } catch (e) {
      error.value = e instanceof Error ? e.message : 'Failed to check for updates';
      status.value = 'error';
    }
  }

  async function downloadUpdate(): Promise<void> {
    const api = getElectronAPI();
    if (!api || status.value === 'downloading') return;

    status.value = 'downloading';
    error.value = null;
    progress.value = { percent: 0, bytesPerSecond: 0, transferred: 0, total: 0 };

    try {
      const result = await api.downloadUpdate();
      if (!result.success) {
        error.value = result.error ?? 'Failed to download update';
        status.value = 'error';
        progress.value = null;
      }
    } catch (e) {
      error.value = e instanceof Error ? e.message : 'Failed to download update';
      status.value = 'error';
      progress.value = null;
    }
  }

  async function revealUpdate(): Promise<void> {
    const api = getElectronAPI();
    if (!api) return;
    await api.revealUpdate();
  }

  async function openUpdate(): Promise<void> {
    const api = getElectronAPI();
    if (!api) return;
    const res = await api.openUpdate();
    if (!res.success && res.error) {
      error.value = res.error;
    }
  }

  async function cancelDownload(): Promise<void> {
    const api = getElectronAPI();
    if (!api) return;
    await api.cancelDownload();
    progress.value = null;
    error.value = null;
    status.value = updateInfo.value ? 'available' : 'idle';
  }

  async function installUpdate(): Promise<void> {
    const api = getElectronAPI();
    if (!api) return;
    await api.installUpdate();
  }

  function dismissUpdate(): void {
    if (isDownloading.value && isMac.value) {
      void cancelDownload();
    }
    status.value = 'idle';
    updateInfo.value = null;
    downloadedFilePath.value = null;
    sha512Verified.value = false;
    progress.value = null;
    error.value = null;
  }

  return {
    status,
    updateInfo,
    progress,
    error,
    currentVersion,
    downloadedFilePath,
    sha512Verified,
    isElectron,
    hasUpdate,
    isDownloading,
    isReadyToInstall,
    isMac,
    checkForUpdates,
    downloadUpdate,
    revealUpdate,
    openUpdate,
    cancelDownload,
    installUpdate,
    dismissUpdate,
  };
}
