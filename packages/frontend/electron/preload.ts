/**
 * Electron Preload Script
 *
 * Exposes a secure, leak-free API to the renderer process via contextBridge.
 */

import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';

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

interface PDFGenerateResult {
  success: boolean;
  error?: string;
}

interface UpdateInfo {
  version: string;
  releaseNotes?: string;
  releaseDate?: string;
}

type EventCallback = (data?: unknown) => void;
type WrappedListener = (_event: IpcRendererEvent, data?: unknown) => void;

const ALLOWED_UPDATER_CHANNELS = new Set([
  'updater:checking',
  'updater:available',
  'updater:not-available',
  'updater:progress',
  'updater:downloaded',
  'updater:error',
]);

const ALLOWED_BACKEND_CHANNELS = new Set([
  'backend:restarting',
  'backend:ready',
  'backend:failed',
]);

// Map original callback -> wrapped IPC listener per channel so removeUpdaterListener actually works
const listenerMap = new Map<string, Map<EventCallback, WrappedListener>>();

function registerListener(
  allowedChannels: Set<string>,
  channel: string,
  callback: EventCallback
): () => void {
  if (!allowedChannels.has(channel)) {
    return () => undefined;
  }

  let channelMap = listenerMap.get(channel);
  if (!channelMap) {
    channelMap = new Map();
    listenerMap.set(channel, channelMap);
  }

  const wrapped: WrappedListener = (_event, data) => callback(data);
  channelMap.set(callback, wrapped);
  ipcRenderer.on(channel, wrapped);

  return () => {
    ipcRenderer.removeListener(channel, wrapped);
    channelMap?.delete(callback);
  };
}

contextBridge.exposeInMainWorld('electronAPI', {
  saveFileDialog: (options: SaveDialogOptions): Promise<SaveDialogResult> => {
    return ipcRenderer.invoke('dialog:saveFile', options);
  },

  selectDirectory: (options?: SelectDirectoryOptions): Promise<SelectDirectoryResult> => {
    return ipcRenderer.invoke('dialog:selectDirectory', options);
  },

  generatePDF: (html: string, filePath: string): Promise<PDFGenerateResult> => {
    return ipcRenderer.invoke('pdf:generate', html, filePath);
  },

  saveTextFile: (content: string, filePath: string): Promise<{ success: boolean; error?: string }> => {
    return ipcRenderer.invoke('file:saveText', content, filePath);
  },

  openFolder: (targetPath: string): Promise<{ success: boolean; error?: string }> => {
    return ipcRenderer.invoke('shell:openFolder', targetPath);
  },

  openLogsFolder: (): Promise<{ success: boolean; error?: string }> => {
    return ipcRenderer.invoke('logs:openFolder');
  },

  saveVaultPassphrase: (passphrase: string): Promise<{ success: boolean }> => {
    return ipcRenderer.invoke('vault:savePassphrase', passphrase);
  },

  clearVaultPassphrase: (): Promise<{ success: boolean }> => {
    return ipcRenderer.invoke('vault:clearPassphrase');
  },

  getVersion: (): Promise<string> => {
    return ipcRenderer.invoke('app:version');
  },

  platform: process.platform,

  getBackendPort: (): Promise<number> => {
    return ipcRenderer.invoke('backend:port');
  },

  getAuthToken: (): Promise<string> => {
    return ipcRenderer.invoke('backend:authToken');
  },

  getStoragePath: (): Promise<string> => {
    return ipcRenderer.invoke('storage:path');
  },

  checkForUpdates: (): Promise<{ success: boolean; updateInfo?: UpdateInfo; error?: string }> => {
    return ipcRenderer.invoke('updater:check');
  },

  downloadUpdate: (): Promise<{ success: boolean; error?: string }> => {
    return ipcRenderer.invoke('updater:download');
  },

  installUpdate: (): Promise<{ success: boolean; error?: string }> => {
    return ipcRenderer.invoke('updater:install');
  },

  revealUpdate: (): Promise<{ success: boolean }> => {
    return ipcRenderer.invoke('updater:reveal');
  },

  openUpdate: (): Promise<{ success: boolean; error?: string }> => {
    return ipcRenderer.invoke('updater:open');
  },

  cancelDownload: (): Promise<void> => {
    return ipcRenderer.invoke('updater:cancel-download');
  },

  getUpdaterState: (): Promise<unknown> => {
    return ipcRenderer.invoke('updater:get-state');
  },

  onUpdaterEvent: (event: string, callback: EventCallback): (() => void) => {
    return registerListener(ALLOWED_UPDATER_CHANNELS, event, callback);
  },

  removeUpdaterListener: (event: string, callback: EventCallback): void => {
    const channelMap = listenerMap.get(event);
    const wrapped = channelMap?.get(callback);
    if (wrapped) {
      ipcRenderer.removeListener(event, wrapped);
      channelMap?.delete(callback);
    }
  },

  onBackendEvent: (event: string, callback: EventCallback): (() => void) => {
    return registerListener(ALLOWED_BACKEND_CHANNELS, event, callback);
  },
});

console.log('Electron preload script loaded');
