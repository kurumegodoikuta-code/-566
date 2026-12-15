import {ExportDestinationMode, ExportSettings} from '../types/survey';
import type {AndroidS5BridgeApi} from '../services/trimbleS5Driver';

export const DEFAULT_EXPORT_SETTINGS: ExportSettings = {
  mode: 'download',
  directoryName: '',
  organizeByJobSubfolder: false,
  filenamePrefix: '',
};

export function normalizeExportSettings(raw?: Partial<ExportSettings>): ExportSettings {
  const mode: ExportDestinationMode =
    raw?.mode === 'ask' ||
    raw?.mode === 'directory' ||
    raw?.mode === 'share' ||
    raw?.mode === 'download'
      ? raw.mode
      : 'download';
  return {
    mode,
    directoryName: typeof raw?.directoryName === 'string' ? raw.directoryName : '',
    organizeByJobSubfolder: Boolean(raw?.organizeByJobSubfolder),
    filenamePrefix: typeof raw?.filenamePrefix === 'string' ? raw.filenamePrefix : '',
  };
}

let activeExportSettings: ExportSettings = {...DEFAULT_EXPORT_SETTINGS};
let activeJobName = '';

export function setActiveExportContext(settings: ExportSettings, jobName: string) {
  activeExportSettings = normalizeExportSettings(settings);
  activeJobName = jobName || '';
}

export function getActiveExportContext(): {settings: ExportSettings; jobName: string} {
  return {settings: activeExportSettings, jobName: activeJobName};
}

export interface ExportResult {
  ok: boolean;
  cancelled?: boolean;
  modeUsed: ExportDestinationMode;
  filename: string;
  destinationLabel: string;
  error?: string;
}

export interface ExportCapabilities {
  isAndroidNative: boolean;
  isCrossOriginIframe: boolean;
  supportsDirectoryPicker: boolean;
  supportsSavePicker: boolean;
  supportsWebShare: boolean;
}

type FsPermissionMode = 'read' | 'readwrite';

interface FsDirectoryHandleLike {
  name: string;
  queryPermission?: (desc?: {mode?: FsPermissionMode}) => Promise<PermissionState>;
  requestPermission?: (desc?: {mode?: FsPermissionMode}) => Promise<PermissionState>;
  getDirectoryHandle: (
    name: string,
    options?: {create?: boolean}
  ) => Promise<FsDirectoryHandleLike>;
  getFileHandle: (name: string, options?: {create?: boolean}) => Promise<FsFileHandleLike>;
}

interface FsFileHandleLike {
  name: string;
  createWritable: () => Promise<{
    write: (data: BlobPart | Uint8Array) => Promise<void>;
    close: () => Promise<void>;
  }>;
}

type WindowWithPickers = Window & {
  AndroidS5Bridge?: AndroidS5BridgeApi;
  showDirectoryPicker?: (options?: {
    id?: string;
    mode?: FsPermissionMode;
    startIn?: string;
  }) => Promise<FsDirectoryHandleLike>;
  showSaveFilePicker?: (options?: {
    suggestedName?: string;
    types?: Array<{description?: string; accept: Record<string, string[]>}>;
  }) => Promise<FsFileHandleLike>;
  __onAndroidExportDirPicked?: (json: string) => void;
};

const IDB_NAME = 's5_export_handles_v1';
const IDB_STORE = 'handles';
const IDB_KEY_DIR = 'export_dir';

function openHandleDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is unavailable'));
      return;
    }
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open handle DB'));
  });
}

async function saveDirHandleToIdb(handle: FsDirectoryHandleLike): Promise<void> {
  const db = await openHandleDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).put(handle, IDB_KEY_DIR);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('Failed to save directory handle'));
  });
  db.close();
}

async function loadDirHandleFromIdb(): Promise<FsDirectoryHandleLike | null> {
  try {
    const db = await openHandleDb();
    const handle = await new Promise<FsDirectoryHandleLike | null>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(IDB_KEY_DIR);
      req.onsuccess = () => resolve((req.result as FsDirectoryHandleLike | undefined) ?? null);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return handle;
  } catch {
    return null;
  }
}

async function clearDirHandleInIdb(): Promise<void> {
  try {
    const db = await openHandleDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(IDB_KEY_DIR);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // ignore
  }
}

function getBridge(): AndroidS5BridgeApi | undefined {
  return (window as unknown as WindowWithPickers).AndroidS5Bridge;
}

export function getExportCapabilities(): ExportCapabilities {
  const win = window as unknown as WindowWithPickers;
  const bridge = win.AndroidS5Bridge;
  const isAndroidNative = Boolean(bridge?.isAndroidNative?.());
  let isCrossOriginIframe = false;
  try {
    isCrossOriginIframe = window.self !== window.top;
  } catch {
    isCrossOriginIframe = true;
  }
  const supportsWebShare =
    typeof navigator !== 'undefined' &&
    typeof navigator.share === 'function' &&
    typeof navigator.canShare === 'function';

  return {
    isAndroidNative,
    isCrossOriginIframe,
    supportsDirectoryPicker: isAndroidNative
      ? Boolean(bridge?.pickExportDirectory)
      : typeof win.showDirectoryPicker === 'function',
    supportsSavePicker: isAndroidNative
      ? Boolean(bridge?.saveTextFile || bridge?.saveBinaryFileBase64)
      : typeof win.showSaveFilePicker === 'function',
    supportsWebShare: isAndroidNative
      ? Boolean(bridge?.shareTextFile || bridge?.shareBinaryFileBase64)
      : supportsWebShare,
  };
}

export function sanitizeFilenameSegment(raw: string): string {
  return raw
    .trim()
    .replace(/[\\/:*?"<>|\u0000-\u001F]+/g, '_')
    .replace(/\s+/g, ' ');
}

export function buildFinalFilename(filename: string, prefix?: string): string {
  const cleanName = sanitizeFilenameSegment(filename) || 'export.txt';
  const cleanPrefix = prefix ? sanitizeFilenameSegment(prefix) : '';
  if (!cleanPrefix) return cleanName;
  if (cleanName.startsWith(cleanPrefix)) return cleanName;
  return `${cleanPrefix}${cleanPrefix.endsWith('_') || cleanPrefix.endsWith('-') ? '' : '_'}${cleanName}`;
}

export function uint8ArrayToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function toUint8Array(data: string | Uint8Array): Uint8Array {
  if (typeof data === 'string') {
    return new TextEncoder().encode(data);
  }
  return data;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function triggerBrowserAnchorDownload(filename: string, bytes: Uint8Array, mime: string) {
  const blob = new Blob([toArrayBuffer(bytes)], {type: mime});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function buildSavePickerTypes(filename: string, mime: string) {
  const extMatch = filename.match(/(\.[a-zA-Z0-9]+)$/);
  const ext = extMatch ? extMatch[1].toLowerCase() : '.txt';
  const cleanMime = mime.split(';')[0].trim() || 'application/octet-stream';
  const labelMap: Record<string, string> = {
    '.dxf': 'AutoCAD DXF 図面',
    '.dwg': 'AutoCAD DWG 図面',
    '.sim': 'SIMA 座標ファイル',
    '.apa': 'APA 観測データ',
    '.csv': 'CSV テキスト',
    '.json': '現場バックアップ JSON',
  };
  return [
    {
      description: labelMap[ext] || '測量データファイル',
      accept: {[cleanMime]: [ext]},
    },
  ];
}

export async function getSavedExportDirectoryInfo(): Promise<{
  configured: boolean;
  name: string;
}> {
  const bridge = getBridge();
  if (bridge?.isAndroidNative?.() && bridge.getExportDirectoryInfoJson) {
    try {
      const parsed = JSON.parse(bridge.getExportDirectoryInfoJson()) as {
        configured?: boolean;
        name?: string;
      };
      return {
        configured: Boolean(parsed?.configured),
        name: parsed?.name || '',
      };
    } catch {
      return {configured: false, name: ''};
    }
  }
  const handle = await loadDirHandleFromIdb();
  if (!handle) return {configured: false, name: ''};
  return {configured: true, name: handle.name};
}

export async function clearSavedExportDirectory(): Promise<void> {
  const bridge = getBridge();
  if (bridge?.isAndroidNative?.() && bridge.clearExportDirectory) {
    bridge.clearExportDirectory();
  }
  await clearDirHandleInIdb();
}

export async function pickExportDirectory(): Promise<{
  ok: boolean;
  cancelled?: boolean;
  name?: string;
  error?: string;
}> {
  const win = window as unknown as WindowWithPickers;
  const bridge = win.AndroidS5Bridge;

  if (bridge?.isAndroidNative?.() && bridge.pickExportDirectory) {
    return await new Promise((resolve) => {
      let settled = false;
      const timer = window.setTimeout(() => {
        if (settled) return;
        settled = true;
        resolve({ok: false, cancelled: true});
      }, 120000);

      win.__onAndroidExportDirPicked = (jsonStr: string) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        try {
          const parsed = JSON.parse(jsonStr) as {
            ok?: boolean;
            cancelled?: boolean;
            name?: string;
            error?: string;
          };
          resolve({
            ok: Boolean(parsed.ok),
            cancelled: Boolean(parsed.cancelled),
            name: parsed.name,
            error: parsed.error,
          });
        } catch {
          resolve({ok: false, error: 'フォルダ情報の取得に失敗しました'});
        }
      };

      bridge.pickExportDirectory!();
    });
  }

  if (typeof win.showDirectoryPicker !== 'function') {
    return {
      ok: false,
      error:
        'このブラウザ環境ではフォルダ指定APIを利用できません。「毎回保存場所を指定」または「標準ダウンロード」をご利用ください。',
    };
  }

  try {
    const handle = await win.showDirectoryPicker({
      id: 's5_survey_export_dir',
      mode: 'readwrite',
    });
    await saveDirHandleToIdb(handle);
    return {ok: true, name: handle.name};
  } catch (err) {
    const domErr = err as {name?: string; message?: string};
    if (domErr?.name === 'AbortError') {
      return {ok: false, cancelled: true};
    }
    if (domErr?.name === 'SecurityError') {
      return {
        ok: false,
        error:
          '埋め込みフレーム（プレビュー枠）内ではブラウザのセキュリティ制限によりフォルダ選択を開けません。新しいタブ / PWA で開くか、「標準ダウンロード」「共有」をご利用ください。',
      };
    }
    return {
      ok: false,
      error: domErr?.message || 'フォルダ選択に失敗しました',
    };
  }
}

export function formatExportDestinationLabel(
  settings: ExportSettings,
  dirNameOverride?: string
): string {
  const dirName = dirNameOverride || settings.directoryName;
  switch (settings.mode) {
    case 'directory':
      return dirName ? `指定フォルダ: ${dirName}` : '指定フォルダ (未選択)';
    case 'ask':
      return '毎回保存場所・ファイル名を指定';
    case 'share':
      return '共有メニュー (他アプリ・クラウドへ送信)';
    default:
      return '標準ダウンロード (既定フォルダ)';
  }
}

export async function exportSurveyFile(params: {
  filename: string;
  data: string | Uint8Array;
  mime?: string;
  exportSettings?: ExportSettings;
  jobName?: string;
  overrideMode?: ExportDestinationMode;
  fallbackOnError?: boolean;
}): Promise<ExportResult> {
  const mime = params.mime || 'text/plain;charset=utf-8';
  const settings = normalizeExportSettings(params.exportSettings ?? activeExportSettings);
  const mode = params.overrideMode ?? settings.mode;
  const jobName = sanitizeFilenameSegment(params.jobName ?? activeJobName);
  const finalFilename = buildFinalFilename(params.filename, settings.filenamePrefix);
  const subfolder =
    settings.organizeByJobSubfolder && jobName ? jobName : '';
  const bytes = toUint8Array(params.data);
  const fallbackOnError = params.fallbackOnError ?? true;

  const win = window as unknown as WindowWithPickers;
  const bridge = win.AndroidS5Bridge;
  const isAndroidNative = Boolean(bridge?.isAndroidNative?.());

  // 1. Directory mode
  if (mode === 'directory') {
    if (isAndroidNative && bridge?.saveFileToExportDirectory) {
      try {
        const resJson = bridge.saveFileToExportDirectory(
          finalFilename,
          mime.split(';')[0].trim() || 'application/octet-stream',
          uint8ArrayToBase64(bytes),
          subfolder
        );
        const res = JSON.parse(resJson) as {
          ok?: boolean;
          pathLabel?: string;
          error?: string;
        };
        if (res.ok) {
          return {
            ok: true,
            modeUsed: 'directory',
            filename: finalFilename,
            destinationLabel: res.pathLabel || `${settings.directoryName || '指定フォルダ'}/${finalFilename}`,
          };
        }
        if (!fallbackOnError) {
          return {
            ok: false,
            modeUsed: 'directory',
            filename: finalFilename,
            destinationLabel: '保存失敗',
            error: res.error || '指定フォルダへの保存に失敗しました',
          };
        }
      } catch (e) {
        if (!fallbackOnError) {
          return {
            ok: false,
            modeUsed: 'directory',
            filename: finalFilename,
            destinationLabel: '保存失敗',
            error: (e as Error)?.message || '指定フォルダへの保存に失敗しました',
          };
        }
      }
    } else {
      try {
        const handle = await loadDirHandleFromIdb();
        if (handle) {
          let perm = handle.queryPermission
            ? await handle.queryPermission({mode: 'readwrite'})
            : 'granted';
          if (perm !== 'granted' && handle.requestPermission) {
            perm = await handle.requestPermission({mode: 'readwrite'});
          }
          if (perm === 'granted') {
            const targetDir = subfolder
              ? await handle.getDirectoryHandle(subfolder, {create: true})
              : handle;
            const fileHandle = await targetDir.getFileHandle(finalFilename, {create: true});
            const writable = await fileHandle.createWritable();
            await writable.write(toArrayBuffer(bytes));
            await writable.close();
            return {
              ok: true,
              modeUsed: 'directory',
              filename: finalFilename,
              destinationLabel: subfolder
                ? `${handle.name}/${subfolder}/${finalFilename}`
                : `${handle.name}/${finalFilename}`,
            };
          }
        }
        if (!fallbackOnError) {
          return {
            ok: false,
            modeUsed: 'directory',
            filename: finalFilename,
            destinationLabel: '指定フォルダ未承認',
            error: '保存先フォルダのアクセス権限がありません。出力先を再選択してください。',
          };
        }
      } catch (e) {
        if (!fallbackOnError) {
          return {
            ok: false,
            modeUsed: 'directory',
            filename: finalFilename,
            destinationLabel: '保存失敗',
            error: (e as Error)?.message || '指定フォルダへの保存に失敗しました',
          };
        }
      }
    }
  }

  // 2. Ask Save Location mode
  if (mode === 'ask') {
    if (isAndroidNative) {
      if (typeof params.data === 'string' && bridge?.saveTextFile) {
        bridge.saveTextFile(finalFilename, params.data);
        return {
          ok: true,
          modeUsed: 'ask',
          filename: finalFilename,
          destinationLabel: `Android保存ダイアログ (${finalFilename})`,
        };
      }
      if (bridge?.saveBinaryFileBase64) {
        bridge.saveBinaryFileBase64(
          finalFilename,
          mime.split(';')[0].trim() || 'application/octet-stream',
          uint8ArrayToBase64(bytes)
        );
        return {
          ok: true,
          modeUsed: 'ask',
          filename: finalFilename,
          destinationLabel: `Android保存ダイアログ (${finalFilename})`,
        };
      }
    } else if (typeof win.showSaveFilePicker === 'function') {
      try {
        const fileHandle = await win.showSaveFilePicker({
          suggestedName: finalFilename,
          types: buildSavePickerTypes(finalFilename, mime),
        });
        const writable = await fileHandle.createWritable();
        await writable.write(toArrayBuffer(bytes));
        await writable.close();
        return {
          ok: true,
          modeUsed: 'ask',
          filename: fileHandle.name || finalFilename,
          destinationLabel: `指定先へ保存 (${fileHandle.name || finalFilename})`,
        };
      } catch (err) {
        const domErr = err as {name?: string; message?: string};
        if (domErr?.name === 'AbortError') {
          return {
            ok: false,
            cancelled: true,
            modeUsed: 'ask',
            filename: finalFilename,
            destinationLabel: 'キャンセル',
          };
        }
        if (!fallbackOnError) {
          return {
            ok: false,
            modeUsed: 'ask',
            filename: finalFilename,
            destinationLabel: '保存ダイアログ不可',
            error:
              domErr?.name === 'SecurityError'
                ? '埋め込みプレビュー枠内では保存ダイアログが制限されています。標準ダウンロードを使用してください。'
                : domErr?.message || '保存ダイアログを開けませんでした',
          };
        }
      }
    }
  }

  // 3. Share mode
  if (mode === 'share') {
    if (isAndroidNative) {
      if (typeof params.data === 'string' && bridge?.shareTextFile) {
        bridge.shareTextFile(finalFilename, params.data);
        return {
          ok: true,
          modeUsed: 'share',
          filename: finalFilename,
          destinationLabel: `共有メニュー (${finalFilename})`,
        };
      }
      if (bridge?.shareBinaryFileBase64) {
        bridge.shareBinaryFileBase64(
          finalFilename,
          mime.split(';')[0].trim() || 'application/octet-stream',
          uint8ArrayToBase64(bytes)
        );
        return {
          ok: true,
          modeUsed: 'share',
          filename: finalFilename,
          destinationLabel: `共有メニュー (${finalFilename})`,
        };
      }
    } else if (
      typeof navigator !== 'undefined' &&
      typeof navigator.share === 'function' &&
      typeof File !== 'undefined'
    ) {
      try {
        const file = new File([toArrayBuffer(bytes)], finalFilename, {
          type: mime.split(';')[0].trim() || 'application/octet-stream',
        });
        if (!navigator.canShare || navigator.canShare({files: [file]})) {
          await navigator.share({
            files: [file],
            title: finalFilename,
          });
          return {
            ok: true,
            modeUsed: 'share',
            filename: finalFilename,
            destinationLabel: `共有シート送信 (${finalFilename})`,
          };
        }
      } catch (err) {
        const domErr = err as {name?: string};
        if (domErr?.name === 'AbortError') {
          return {
            ok: false,
            cancelled: true,
            modeUsed: 'share',
            filename: finalFilename,
            destinationLabel: '共有キャンセル',
          };
        }
        if (!fallbackOnError) {
          return {
            ok: false,
            modeUsed: 'share',
            filename: finalFilename,
            destinationLabel: '共有失敗',
            error: '共有シートを起動できませんでした',
          };
        }
      }
    }
  }

  // 4. Standard Download (or Android native fallback)
  if (isAndroidNative) {
    if (typeof params.data === 'string' && bridge?.saveTextFile) {
      bridge.saveTextFile(finalFilename, params.data);
      return {
        ok: true,
        modeUsed: 'download',
        filename: finalFilename,
        destinationLabel: `端末保存 (${finalFilename})`,
      };
    }
    if (bridge?.saveBinaryFileBase64) {
      bridge.saveBinaryFileBase64(
        finalFilename,
        mime.split(';')[0].trim() || 'application/octet-stream',
        uint8ArrayToBase64(bytes)
      );
      return {
        ok: true,
        modeUsed: 'download',
        filename: finalFilename,
        destinationLabel: `端末保存 (${finalFilename})`,
      };
    }
  }

  triggerBrowserAnchorDownload(finalFilename, bytes, mime);
  return {
    ok: true,
    modeUsed: 'download',
    filename: finalFilename,
    destinationLabel: `ダウンロードフォルダ (${finalFilename})`,
  };
}
