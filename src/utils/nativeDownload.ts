import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';

export interface NativeDownloadProgressEvent {
  fileId: string;
  bytesReceived: number;
  totalBytes: number;
  speedBytesPerSec: number;
}

export interface NativeDownloadResult {
  uri: string;
  filename: string;
  size: number;
  sha256: string;
  shaVerified: boolean;
}

interface NativeDownloadPluginInterface {
  downloadToDownloads(opts: {
    fileId: string;
    url: string;
    token?: string;
    filename?: string;
    mimeType?: string;
    size?: number;
    sha256?: string;
  }): Promise<NativeDownloadResult>;
  addListener(
    eventName: 'downloadProgress',
    listenerFunc: (event: NativeDownloadProgressEvent) => void
  ): Promise<PluginListenerHandle>;
}

const NativeDownload = registerPlugin<NativeDownloadPluginInterface>('NativeDownload');

export function isAndroidNativeDownloadAvailable(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('NativeDownload');
}

export async function downloadFileToAndroidDownloads(opts: {
  fileId: string;
  url: string;
  token?: string;
  filename?: string;
  mimeType?: string;
  size?: number;
  sha256?: string;
  onProgress?: (event: NativeDownloadProgressEvent) => void;
}): Promise<NativeDownloadResult> {
  let listenerHandle: PluginListenerHandle | null = null;
  if (opts.onProgress) {
    try {
      listenerHandle = await NativeDownload.addListener('downloadProgress', (ev) => {
        if (ev.fileId === opts.fileId) {
          opts.onProgress?.(ev);
        }
      });
    } catch {
      listenerHandle = null;
    }
  }

  try {
    return await NativeDownload.downloadToDownloads({
      fileId: opts.fileId,
      url: opts.url,
      token: opts.token,
      filename: opts.filename,
      mimeType: opts.mimeType,
      size: opts.size,
      sha256: opts.sha256,
    });
  } finally {
    await listenerHandle?.remove().catch(() => undefined);
  }
}
