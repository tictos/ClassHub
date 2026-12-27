/**
 * Zero-dependency streaming ZIP (STORE mode, UTF-8) packager for complete folder transfers.
 *
 * Uses lazy Blob references (`BlobPart[]`) so packing even multi-gigabyte folders
 * preserves the full nested directory hierarchy (`Dossier/sous-dossier/fichier.pdf`)
 * without duplicating file contents in RAM, while remaining 100% compatible with
 * ClassMesh P2P chunked upload, WebRTC swarm, SHA-256 verification, and 1-click download.
 */

export interface FolderZipEntry {
  /** Relative path inside the ZIP (e.g. "TP_Reseaux/src/main.py") */
  relativePath: string;
  /** Source file or blob */
  blob: Blob;
  /** Optional lastModified timestamp in ms */
  lastModified?: number;
}

export interface FolderSummary {
  folderName: string;
  archiveName: string;
  fileCount: number;
  totalBytes: number;
  samplePaths: string[];
}

const CRC32_CHUNK_BYTES = 4 * 1024 * 1024; // 4 MiB streaming slice for CRC32 calculation
const ZIP32_MAX_U32 = 0xffffffff;
const ZIP32_MAX_U16 = 0xffff;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function updateCrc32(crc: number, bytes: Uint8Array): number {
  let c = crc ^ 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

export function computeCrc32Bytes(bytes: Uint8Array): number {
  return updateCrc32(0, bytes);
}

export async function computeBlobCrc32(blob: Blob, signal?: AbortSignal): Promise<number> {
  let crc = 0;
  let offset = 0;
  while (offset < blob.size) {
    if (signal?.aborted) {
      throw new DOMException('Préparation du dossier annulée', 'AbortError');
    }
    const end = Math.min(blob.size, offset + CRC32_CHUNK_BYTES);
    const buf = await blob.slice(offset, end).arrayBuffer();
    crc = updateCrc32(crc, new Uint8Array(buf));
    offset = end;
  }
  return crc >>> 0;
}

/**
 * Normalizes a relative path for safe inclusion inside a ZIP archive.
 * Strips drive letters, leading slashes, and path traversal segments (`..`).
 */
export function sanitizeZipPath(rawPath: string): string {
  const normalized = rawPath
    .replace(/\\/g, '/')
    .replace(/^[a-zA-Z]:/, '')
    .split('/')
    .filter((segment) => segment.length > 0 && segment !== '.' && segment !== '..')
    .join('/');
  return normalized || 'fichier';
}

function toDosTimeDate(timestampMs?: number): { dosTime: number; dosDate: number } {
  const d = new Date(timestampMs && Number.isFinite(timestampMs) ? timestampMs : Date.now());
  const year = Math.max(1980, Math.min(2107, d.getFullYear()));
  const dosTime =
    ((d.getHours() & 0x1f) << 11) |
    ((d.getMinutes() & 0x3f) << 5) |
    ((Math.floor(d.getSeconds() / 2)) & 0x1f);
  const dosDate =
    (((year - 1980) & 0x7f) << 9) |
    (((d.getMonth() + 1) & 0x0f) << 5) |
    (d.getDate() & 0x1f);
  return { dosTime, dosDate };
}

/**
 * Extracts root folder name, archive filename, count, and total size from selected folder entries.
 */
export function extractFolderSummary(
  entries: FolderZipEntry[],
  fallbackName = 'Dossier-Partage'
): FolderSummary {
  const cleanedPaths = entries.map((e) => sanitizeZipPath(e.relativePath));
  const firstSegments = new Set(
    cleanedPaths
      .map((p) => (p.includes('/') ? p.split('/')[0] : ''))
      .filter((seg) => seg.length > 0)
  );

  const rawFolderName =
    firstSegments.size === 1 ? Array.from(firstSegments)[0] : fallbackName;
  const safeFolderName = rawFolderName.replace(/[<>:"/\\|?*]+/g, '_').trim() || fallbackName;
  const archiveName = safeFolderName.toLowerCase().endsWith('.zip')
    ? safeFolderName
    : `${safeFolderName}.zip`;

  const totalBytes = entries.reduce((sum, e) => sum + e.blob.size, 0);

  return {
    folderName: safeFolderName,
    archiveName,
    fileCount: entries.length,
    totalBytes,
    samplePaths: cleanedPaths.slice(0, 4),
  };
}

/**
 * Builds a PKWARE ZIP / ZIP64 archive (STORE mode, UTF-8 filenames) lazily backed by Blobs.
 * Zero memory duplication of file payloads — automatically emits ZIP64 headers above 4 GiB
 * or 65 535 entries so folders of any size (including > 1 TB) stay valid across Windows, macOS, Linux, and Android.
 */
export async function buildStoreZipBlob(
  entries: FolderZipEntry[],
  options: {
    signal?: AbortSignal;
    onProgress?: (processedFiles: number, totalFiles: number) => void;
    forceZip64?: boolean;
  } = {}
): Promise<Blob> {
  if (entries.length === 0) {
    throw new Error('Le dossier sélectionné ne contient aucun fichier.');
  }

  const encoder = new TextEncoder();
  const bodyParts: BlobPart[] = [];
  const centralDirHeaders: Uint8Array<ArrayBuffer>[] = [];
  const forceZip64 = Boolean(options.forceZip64);

  let offset = 0;
  let processed = 0;
  let usedZip64Entries = false;

  // Deduplicate paths cleanly so no two entries collide inside the ZIP
  const usedPaths = new Set<string>();

  for (const entry of entries) {
    if (options.signal?.aborted) {
      throw new DOMException('Préparation du dossier annulée', 'AbortError');
    }

    let safePath = sanitizeZipPath(entry.relativePath);
    if (usedPaths.has(safePath)) {
      const dotIdx = safePath.lastIndexOf('.');
      const base = dotIdx > safePath.lastIndexOf('/') ? safePath.slice(0, dotIdx) : safePath;
      const ext = dotIdx > safePath.lastIndexOf('/') ? safePath.slice(dotIdx) : '';
      let suffix = 2;
      while (usedPaths.has(`${base}_${suffix}${ext}`)) suffix += 1;
      safePath = `${base}_${suffix}${ext}`;
    }
    usedPaths.add(safePath);

    const nameBytes = encoder.encode(safePath);
    const size = entry.blob.size;
    const needSize64 = forceZip64 || size >= ZIP32_MAX_U32;
    const needOffset64 = forceZip64 || offset >= ZIP32_MAX_U32;
    const needCdZip64 = needSize64 || needOffset64;
    if (needCdZip64) {
      usedZip64Entries = true;
    }

    const crc32 = await computeBlobCrc32(entry.blob, options.signal);
    const { dosTime, dosDate } = toDosTimeDate(entry.lastModified);

    // Local File Header (30 bytes + filename + optional 20-byte ZIP64 extended info)
    const lfhExtraLen = needSize64 ? 20 : 0;
    const localHeader = new Uint8Array(30 + nameBytes.length + lfhExtraLen);
    const lhv = new DataView(localHeader.buffer);
    lhv.setUint32(0, 0x04034b50, true); // Local file header signature
    lhv.setUint16(4, needSize64 ? 45 : 20, true); // Version needed to extract (4.5 for ZIP64, 2.0 otherwise)
    lhv.setUint16(6, 0x0800, true); // General purpose bit flag: UTF-8 encoding
    lhv.setUint16(8, 0, true); // Compression method: 0 = STORE
    lhv.setUint16(10, dosTime, true);
    lhv.setUint16(12, dosDate, true);
    lhv.setUint32(14, crc32, true);
    lhv.setUint32(18, needSize64 ? ZIP32_MAX_U32 : size >>> 0, true);
    lhv.setUint32(22, needSize64 ? ZIP32_MAX_U32 : size >>> 0, true);
    lhv.setUint16(26, nameBytes.length, true);
    lhv.setUint16(28, lfhExtraLen, true);
    localHeader.set(nameBytes, 30);
    if (needSize64) {
      const extPos = 30 + nameBytes.length;
      lhv.setUint16(extPos, 0x0001, true); // ZIP64 extended information extra field ID
      lhv.setUint16(extPos + 2, 16, true); // Data size: 8-byte uncompressed + 8-byte compressed
      lhv.setBigUint64(extPos + 4, BigInt(size), true);
      lhv.setBigUint64(extPos + 12, BigInt(size), true);
    }

    // Central Directory File Header (46 bytes + filename + optional ZIP64 extended info)
    const cdExtraPayloadLen = (needSize64 ? 16 : 0) + (needOffset64 ? 8 : 0);
    const cdExtraLen = cdExtraPayloadLen > 0 ? 4 + cdExtraPayloadLen : 0;
    const cdHeader = new Uint8Array(46 + nameBytes.length + cdExtraLen);
    const cdv = new DataView(cdHeader.buffer);
    cdv.setUint32(0, 0x02014b50, true); // Central file header signature
    cdv.setUint16(4, needCdZip64 ? 45 : 20, true); // Version made by
    cdv.setUint16(6, needCdZip64 ? 45 : 20, true); // Version needed to extract
    cdv.setUint16(8, 0x0800, true); // UTF-8 flag
    cdv.setUint16(10, 0, true); // STORE
    cdv.setUint16(12, dosTime, true);
    cdv.setUint16(14, dosDate, true);
    cdv.setUint32(16, crc32, true);
    cdv.setUint32(20, needSize64 ? ZIP32_MAX_U32 : size >>> 0, true);
    cdv.setUint32(24, needSize64 ? ZIP32_MAX_U32 : size >>> 0, true);
    cdv.setUint16(28, nameBytes.length, true);
    cdv.setUint16(30, cdExtraLen, true);
    cdv.setUint16(32, 0, true); // File comment length
    cdv.setUint16(34, 0, true); // Disk number start
    cdv.setUint16(36, 0, true); // Internal file attributes
    cdv.setUint32(38, 0, true); // External file attributes
    cdv.setUint32(42, needOffset64 ? ZIP32_MAX_U32 : offset >>> 0, true); // Relative offset of local header
    cdHeader.set(nameBytes, 46);
    if (cdExtraLen > 0) {
      let pos = 46 + nameBytes.length;
      cdv.setUint16(pos, 0x0001, true);
      pos += 2;
      cdv.setUint16(pos, cdExtraPayloadLen, true);
      pos += 2;
      if (needSize64) {
        cdv.setBigUint64(pos, BigInt(size), true);
        pos += 8;
        cdv.setBigUint64(pos, BigInt(size), true);
        pos += 8;
      }
      if (needOffset64) {
        cdv.setBigUint64(pos, BigInt(offset), true);
      }
    }

    bodyParts.push(localHeader, entry.blob);
    centralDirHeaders.push(cdHeader);
    offset += localHeader.length + size;

    processed += 1;
    options.onProgress?.(processed, entries.length);
  }

  let centralDirSize = 0;
  for (const h of centralDirHeaders) {
    centralDirSize += h.length;
    bodyParts.push(h);
  }

  const centralDirStartOffset = offset;
  const needZip64End =
    forceZip64 ||
    usedZip64Entries ||
    centralDirStartOffset >= ZIP32_MAX_U32 ||
    centralDirSize >= ZIP32_MAX_U32 ||
    entries.length >= ZIP32_MAX_U16;

  if (needZip64End) {
    const zip64EocdOffset = centralDirStartOffset + centralDirSize;

    // ZIP64 End of Central Directory Record (56 bytes)
    const zip64Eocd = new Uint8Array(56);
    const z64v = new DataView(zip64Eocd.buffer);
    z64v.setUint32(0, 0x06064b50, true);
    z64v.setBigUint64(4, 44n, true); // Size of remaining record
    z64v.setUint16(12, 45, true); // Version made by
    z64v.setUint16(14, 45, true); // Version needed to extract
    z64v.setUint32(16, 0, true); // Number of this disk
    z64v.setUint32(20, 0, true); // Disk where central directory starts
    z64v.setBigUint64(24, BigInt(entries.length), true);
    z64v.setBigUint64(32, BigInt(entries.length), true);
    z64v.setBigUint64(40, BigInt(centralDirSize), true);
    z64v.setBigUint64(48, BigInt(centralDirStartOffset), true);
    bodyParts.push(zip64Eocd);

    // ZIP64 End of Central Directory Locator (20 bytes)
    const zip64Locator = new Uint8Array(20);
    const z64lv = new DataView(zip64Locator.buffer);
    z64lv.setUint32(0, 0x07064b50, true);
    z64lv.setUint32(4, 0, true); // Disk with start of ZIP64 EOCD
    z64lv.setBigUint64(8, BigInt(zip64EocdOffset), true);
    z64lv.setUint32(16, 1, true); // Total number of disks
    bodyParts.push(zip64Locator);
  }

  // Standard End of Central Directory Record (22 bytes)
  const eocd = new Uint8Array(22);
  const eocdv = new DataView(eocd.buffer);
  eocdv.setUint32(0, 0x06054b50, true); // EOCD signature
  eocdv.setUint16(4, 0, true); // Number of this disk
  eocdv.setUint16(6, 0, true); // Disk where central directory starts
  const count32 = forceZip64 || entries.length >= ZIP32_MAX_U16 ? ZIP32_MAX_U16 : entries.length;
  const cdSize32 =
    forceZip64 || centralDirSize >= ZIP32_MAX_U32 ? ZIP32_MAX_U32 : centralDirSize >>> 0;
  const cdOffset32 =
    forceZip64 || centralDirStartOffset >= ZIP32_MAX_U32
      ? ZIP32_MAX_U32
      : centralDirStartOffset >>> 0;
  eocdv.setUint16(8, count32, true);
  eocdv.setUint16(10, count32, true);
  eocdv.setUint32(12, cdSize32, true);
  eocdv.setUint32(16, cdOffset32, true);
  eocdv.setUint16(20, 0, true); // Comment length
  bodyParts.push(eocd);

  return new Blob(bodyParts, { type: 'application/zip' });
}

interface WebkitFileSystemEntry {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  fullPath?: string;
  file?: (success: (file: File) => void, error?: (err: unknown) => void) => void;
  createReader?: () => {
    readEntries: (
      success: (entries: WebkitFileSystemEntry[]) => void,
      error?: (err: unknown) => void
    ) => void;
  };
}

async function readDirectoryEntryRecursive(
  entry: WebkitFileSystemEntry,
  prefix: string,
  out: FolderZipEntry[]
): Promise<void> {
  if (entry.isFile && entry.file) {
    const file = await new Promise<File>((resolve, reject) => {
      entry.file!(resolve, reject);
    });
    const relPath = prefix ? `${prefix}/${entry.name}` : entry.name;
    out.push({
      relativePath: sanitizeZipPath(relPath),
      blob: file,
      lastModified: file.lastModified,
    });
    return;
  }

  if (entry.isDirectory && entry.createReader) {
    const reader = entry.createReader();
    const dirPrefix = prefix ? `${prefix}/${entry.name}` : entry.name;
    // FileSystemDirectoryReader.readEntries returns batches (typically 100 entries) until empty []
    while (true) {
      const batch = await new Promise<WebkitFileSystemEntry[]>((resolve, reject) => {
        reader.readEntries(resolve, reject);
      });
      if (!batch || batch.length === 0) break;
      for (const child of batch) {
        await readDirectoryEntryRecursive(child, dirPrefix, out);
      }
    }
  }
}

export interface DroppedSelectionResult {
  kind: 'folder' | 'files';
  entries: FolderZipEntry[];
  files: File[];
}

/**
 * Reads dragged-and-dropped items from a DataTransfer object, recursively traversing
 * any dropped directories via `webkitGetAsEntry()` while staying compatible with regular file drops.
 */
export async function extractDroppedSelection(
  dataTransfer: DataTransfer
): Promise<DroppedSelectionResult> {
  const items = Array.from(dataTransfer.items || []);
  const webkitEntries: WebkitFileSystemEntry[] = [];
  let hasDirectory = false;

  for (const item of items) {
    const maybeGetEntry = (item as DataTransferItem & {
      webkitGetAsEntry?: () => WebkitFileSystemEntry | null;
    }).webkitGetAsEntry;
    if (typeof maybeGetEntry === 'function') {
      const entry = maybeGetEntry.call(item);
      if (entry) {
        if (entry.isDirectory) hasDirectory = true;
        webkitEntries.push(entry);
      }
    }
  }

  if (hasDirectory && webkitEntries.length > 0) {
    const collected: FolderZipEntry[] = [];
    for (const entry of webkitEntries) {
      await readDirectoryEntryRecursive(entry, '', collected);
    }
    return { kind: 'folder', entries: collected, files: [] };
  }

  const droppedFiles = Array.from(dataTransfer.files || []);
  return {
    kind: 'files',
    entries: droppedFiles.map((file) => ({
      relativePath: sanitizeZipPath(
        (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name
      ),
      blob: file,
      lastModified: file.lastModified,
    })),
    files: droppedFiles,
  };
}

/**
 * Converts a FileList returned by `<input type="file" webkitdirectory />` into normalized FolderZipEntry items.
 */
export function entriesFromFolderFileList(fileList: FileList | File[]): FolderZipEntry[] {
  return Array.from(fileList).map((file) => {
    const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
    return {
      relativePath: sanitizeZipPath(rel),
      blob: file,
      lastModified: file.lastModified,
    };
  });
}
