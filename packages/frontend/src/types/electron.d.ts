/**
 * Electron API type definitions
 *
 * Global ambient types describing the API exposed by the preload script.
 */

interface SaveDialogOptions {
  title: string;
  defaultPath: string;
  filters: Array<{ name: string; extensions: string[] }>;
}

interface SaveDialogResult {
  canceled: boolean;
  filePath?: string;
}

interface SelectDirectoryOptions {
  title?: string;
  defaultPath?: string;
}

interface SelectDirectoryResult {
  canceled: boolean;
  filePath?: string;
}

interface ElectronUpdaterInfo {
  version: string;
  releaseNotes?: string;
  releaseDate?: string;
}

interface ElectronUpdaterStateSnapshot {
  status: 'idle' | 'checking' | 'available' | 'not-available' | 'downloading' | 'downloaded' | 'error';
  updateInfo: ElectronUpdaterInfo | null;
  progress: {
    percent: number;
    bytesPerSecond: number;
    transferred: number;
    total: number;
  } | null;
  error: string | null;
  downloadedFilePath: string | null;
  sha512Verified: boolean;
}

interface ElectronAPI {
  // File dialogs
  saveFileDialog: (options: SaveDialogOptions) => Promise<SaveDialogResult>;
  selectDirectory: (options?: SelectDirectoryOptions) => Promise<SelectDirectoryResult>;

  // PDF & text exports
  generatePDF: (html: string, filePath: string) => Promise<{ success: boolean; error?: string }>;
  saveTextFile: (content: string, filePath: string) => Promise<{ success: boolean; error?: string }>;

  // Folder & Vault helpers
  openFolder: (targetPath: string) => Promise<{ success: boolean; error?: string }>;
  openLogsFolder: () => Promise<{ success: boolean; error?: string }>;
  saveVaultPassphrase: (passphrase: string) => Promise<{ success: boolean }>;
  clearVaultPassphrase: () => Promise<{ success: boolean }>;

  // App info
  getVersion: () => Promise<string>;
  platform: NodeJS.Platform;

  // Backend info
  getBackendPort: () => Promise<number>;
  getAuthToken: () => Promise<string>;
  getStoragePath: () => Promise<string>;

  // Auto-updater
  checkForUpdates: () => Promise<{
    success: boolean;
    updateInfo?: ElectronUpdaterInfo;
    error?: string;
  }>;
  downloadUpdate: () => Promise<{ success: boolean; error?: string }>;
  installUpdate: () => Promise<{ success: boolean; error?: string }>;
  revealUpdate: () => Promise<{ success: boolean }>;
  openUpdate: () => Promise<{ success: boolean; error?: string }>;
  cancelDownload: () => Promise<void>;
  getUpdaterState: () => Promise<ElectronUpdaterStateSnapshot>;
  onUpdaterEvent: (event: string, callback: (data?: unknown) => void) => () => void;
  removeUpdaterListener: (event: string, callback: (data?: unknown) => void) => void;
  onBackendEvent: (event: string, callback: (data?: unknown) => void) => () => void;
}

interface Window {
  electronAPI?: ElectronAPI;
}
