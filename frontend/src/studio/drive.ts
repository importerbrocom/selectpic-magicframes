// Browser-side Google Drive API v3 client.
//
// Uses a public Drive API key (set at build time via VITE_GOOGLE_API_KEY) to
// read PUBLIC folders — the key can only see folders/files shared as
// "Anyone with the link". No backend required.

import { authHeader } from './api';

export interface DriveFolder {
  id: string;
  name: string;
}

export interface DrivePhoto {
  id: string;
  name: string;
  /** Large image URL for the zoom / cover view. */
  url: string;
  /** Grid thumbnail URL. */
  thumbnail: string;
  /**
   * Google's own hosted thumbnail base (lh3.googleusercontent.com, no size
   * suffix) when available — higher quality than the generic thumbnail
   * endpoint. Use `sizedLink()` to request a specific width.
   */
  hostedBase: string | null;
}

const API_BASE = 'https://www.googleapis.com/drive/v3/files';
const FOLDER_MIME = 'application/vnd.google-apps.folder';

export function getApiKey(): string {
  return (import.meta.env.VITE_GOOGLE_API_KEY as string | undefined) ?? '';
}

/**
 * Extract a Drive folder ID from either a raw ID or a full share URL such as
 * https://drive.google.com/drive/folders/<ID>?usp=sharing
 */
export function parseFolderId(input: string): string {
  const value = (input || '').trim();
  if (!value) return '';
  // /folders/<id>
  const folders = value.match(/\/folders\/([a-zA-Z0-9_-]+)/);
  if (folders) return folders[1];
  // ?id=<id> or &id=<id>
  const idParam = value.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  if (idParam) return idParam[1];
  // /d/<id>
  const d = value.match(/\/d\/([a-zA-Z0-9_-]+)/);
  if (d) return d[1];
  // Already looks like a bare ID.
  if (/^[a-zA-Z0-9_-]{10,}$/.test(value)) return value;
  return '';
}

/**
 * A sized thumbnail URL that renders reliably for public Drive files.
 * (The old `uc?export=view` endpoint is rate-limited/deprecated and often
 * fails, so we use the thumbnail endpoint at the requested width for every
 * size — grid, cover and full-screen zoom.)
 */
/**
 * Turn a pasted cover link into a URL an <img> can load.
 *  - Drive share links (file/d/<id>/view, open?id=, uc?id=, thumbnail?id=)
 *    are web pages, not images: convert to Google's direct image host.
 *  - Google Photos share links (photos.app.goo.gl / photos.google.com) are
 *    albums, not images, and can't be converted: returned as-is.
 *  - Anything else passes through unchanged.
 * Also applied when rendering, so covers saved before this fix still work.
 */
export function normalizeCoverUrl(input: string | null | undefined): string {
  const v = (input ?? '').trim();
  if (!v) return '';
  if (!/drive\.google\.com|docs\.google\.com|drive\.usercontent\.google\.com/.test(v)) {
    return v;
  }
  const m = v.match(/\/file\/d\/([\w-]+)/) || v.match(/[?&]id=([\w-]+)/);
  return m ? `https://lh3.googleusercontent.com/d/${m[1]}=w1600` : v;
}

export function thumbUrl(id: string, size = 1000): string {
  return `https://drive.google.com/thumbnail?id=${id}&sz=w${size}`;
}

/**
 * Google's Drive `thumbnailLink` looks like
 *   https://lh3.googleusercontent.com/drive-storage/<...>=s220
 * Strip the trailing `=s<N>` / `=w<N>-h<N>` size suffix so we can request a
 * larger, sharper render. Returns the base without a size suffix.
 */
function hostedBaseFromLink(link?: string): string | null {
  if (!link || !link.includes('googleusercontent.com')) return null;
  return link.replace(/=[swh].*$/i, '');
}

/**
 * Request a specific width from a hosted googleusercontent base.
 * `-rj` = high-quality JPEG, no upscaling — sharper than the default render.
 */
export function sizedLink(base: string, width: number): string {
  return `${base}=w${width}-rj`;
}

/**
 * Best available image URL at the given width: prefers the high-quality
 * googleusercontent host, falling back to the generic thumbnail endpoint.
 */
export function bestImageUrl(photo: DrivePhoto, width: number): string {
  return photo.hostedBase
    ? sizedLink(photo.hostedBase, width)
    : thumbUrl(photo.id, width);
}

const SHORTCUT_MIME = 'application/vnd.google-apps.shortcut';

// Resource keys for folders/files shared with an older (pre-2021) link.
// Without the key, Google returns an empty listing instead of an error.
const resourceKeys = new Map<string, string>();

/** Remember the `resourcekey=` of a pasted Drive link, if it has one. */
export function registerDriveLink(link: string | null | undefined): void {
  const v = link ?? '';
  const id = parseFolderId(v);
  const rk = v.match(/[?&]resourcekey=([\w-]+)/i);
  if (id && rk) resourceKeys.set(id, rk[1]);
}

function resourceKeyHeader(): Record<string, string> {
  if (!resourceKeys.size) return {};
  return {
    'X-Goog-Drive-Resource-Keys': [...resourceKeys]
      .map(([id, rk]) => `${id}/${rk}`)
      .join(','),
  };
}

async function listFiles(query: string, key: string): Promise<DriveFileRaw[]> {
  const files: DriveFileRaw[] = [];
  let pageToken: string | undefined;

  do {
    const params = new URLSearchParams({
      key,
      q: query,
      fields:
        'nextPageToken,files(id,name,mimeType,thumbnailLink,resourceKey,shortcutDetails(targetId,targetMimeType,targetResourceKey))',
      pageSize: '100',
      supportsAllDrives: 'true',
      includeItemsFromAllDrives: 'true',
    });
    if (pageToken) params.set('pageToken', pageToken);

    const res = await fetch(`${API_BASE}?${params.toString()}`, {
      headers: resourceKeyHeader(),
    });
    if (!res.ok) {
      let message = `Drive request failed (${res.status})`;
      try {
        const body = await res.json();
        message = body?.error?.message ?? message;
      } catch {
        // keep default message
      }
      throw new Error(message);
    }
    const body = (await res.json()) as DriveListResponse;
    for (const f of body.files ?? []) {
      if (f.resourceKey) resourceKeys.set(f.id, f.resourceKey);
      const sd = f.shortcutDetails;
      if (sd?.targetId && sd.targetResourceKey) {
        resourceKeys.set(sd.targetId, sd.targetResourceKey);
      }
      files.push(f);
    }
    pageToken = body.nextPageToken;
  } while (pageToken);

  return files;
}

interface DriveFileRaw {
  id: string;
  name: string;
  mimeType: string;
  thumbnailLink?: string;
  resourceKey?: string;
  shortcutDetails?: {
    targetId?: string;
    targetMimeType?: string;
    targetResourceKey?: string;
  };
}
interface DriveListResponse {
  files?: DriveFileRaw[];
  nextPageToken?: string;
}

/** List immediate sub-folders of a folder (the "events"). */
export async function listSubFolders(
  folderId: string,
  key: string,
): Promise<DriveFolder[]> {
  const q = `'${folderId}' in parents and mimeType = '${FOLDER_MIME}' and trashed = false`;
  const files = await listFiles(q, key);
  return files
    .map((f) => ({ id: f.id, name: f.name }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Direct-download URL for a public Drive file (original bytes). */
export function downloadUrl(id: string): string {
  return `https://drive.google.com/uc?export=download&id=${id}`;
}

/** Trigger a browser save of a blob under the given filename. */
function saveBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Revoke after a tick so the download has a chance to start.
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/** Ensure a filename has a usable image extension. */
function ensureImageExt(name: string): string {
  return /\.(jpe?g|png|webp|gif|heic|tiff?|bmp)$/i.test(name)
    ? name
    : name + '.jpg';
}

/**
 * Download ONE public Drive photo directly as an image file (no ZIP).
 *
 * Tries a direct client-side fetch of the Drive bytes first (keeps the real
 * filename and avoids the backend). If that's blocked (CORS) it asks the
 * backend for just this file's bytes and saves them. Falls back to opening
 * the Drive download URL in a new tab as a last resort.
 */
export async function downloadSinglePhoto(
  fileId: string,
  fileName: string,
  albumId?: number,
): Promise<void> {
  const name = ensureImageExt(fileName || fileId);

  // 1) Direct client-side fetch (fastest, no server work).
  try {
    const res = await fetch(downloadUrl(fileId), { mode: 'cors' });
    if (res.ok) {
      const blob = await res.blob();
      if (!blob.type.includes('text/html') && blob.size > 0) {
        saveBlob(blob, name);
        return;
      }
    }
  } catch {
    // CORS or network — fall through to the backend.
  }

  // 2) Backend single-file fetch (reuses the public downloader, no zip).
  if (BACKEND_BASE) {
    const res = await fetch(`${BACKEND_BASE}/api/photos/file`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: '*/*',
        ...authHeader(albumId),
      },
      body: JSON.stringify({ file_id: fileId, file_name: name }),
    });
    if (res.ok) {
      saveBlob(await res.blob(), name);
      return;
    }
    if (res.status === 401 || res.status === 403) {
      throw new Error(
        'Your album session has expired. Please re-open the album link and enter the password again.',
      );
    }
  }

  // 3) Last resort: open the Drive download page.
  window.open(downloadUrl(fileId), '_blank', 'noopener');
}

const BACKEND_BASE =
  (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(
    /\/$/,
    '',
  ) ?? '';

export interface ZipFile {
  file_id: string;
  file_name?: string;
}

/** Photos per request. The server fetches each batch in parallel. */
const ZIP_BATCH = 16;

/**
 * Build a ZIP of the given Drive photos in short batches, then download it.
 * Each batch is a separate request, so a large album never hits the server's
 * time limit. onProgress reports (photos done, total).
 */
export async function downloadSelectedZip(
  album: string,
  type: string,
  files: ZipFile[],
  albumId?: number,
  onProgress?: (done: number, total: number) => void,
): Promise<void> {
  if (!BACKEND_BASE) {
    throw new Error(
      'Downloads need the backend API (set VITE_API_BASE_URL in the build).',
    );
  }

  const post = async (path: string, body: unknown): Promise<Record<string, unknown>> => {
    const res = await fetch(`${BACKEND_BASE}/api/photos/zip/${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...authHeader(albumId),
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      let message = '';
      try {
        const data = await res.json();
        message = data.message ?? '';
      } catch {
        // Non-JSON error page (gateway timeout, HTML 500, etc.)
      }
      if (!message) {
        if (res.status === 401 || res.status === 403) {
          message = 'Your album session has expired. Please re-open the album link and enter the password again.';
        } else {
          message = `Download failed (HTTP ${res.status}). Please try again.`;
        }
      }
      throw new Error(message);
    }
    return (await res.json()) as Record<string, unknown>;
  };

  const started = await post('start', { album, type });
  const job = String(started.job ?? '');
  if (!job) throw new Error('The download could not be started.');

  // The server may finish only part of a batch within its time budget and
  // reports how many photos it handled; the rest go in the next request.
  let index = 0;
  while (index < files.length) {
    const batch = files.slice(index, index + ZIP_BATCH);
    const res = await post('step', { job, files: batch });
    index += Math.max(1, Number(res.processed ?? batch.length));
    onProgress?.(Math.min(index, files.length), files.length);
  }

  const finished = await post('finish', { job });
  if (!finished.total) throw new Error('No photos could be added to the download.');

  // Navigate to the one-time download link; the browser saves the file.
  const a = document.createElement('a');
  a.href = `${BACKEND_BASE}/api/photos/zip/${job}/download`;
  a.setAttribute('download', '');
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

function toPhoto(f: DriveFileRaw): DrivePhoto {
  const hostedBase = hostedBaseFromLink(f.thumbnailLink);
  return {
    id: f.id,
    name: f.name,
    // Prefer the high-quality googleusercontent host for both the large
    // render and the grid thumbnail; fall back to the generic endpoint.
    url: hostedBase ? sizedLink(hostedBase, 1600) : thumbUrl(f.id, 1600),
    thumbnail: hostedBase ? sizedLink(hostedBase, 700) : thumbUrl(f.id, 700),
    hostedBase,
  };
}

/** List image files directly inside a folder (not its sub-folders). */
export async function listImages(
  folderId: string,
  key: string,
): Promise<DrivePhoto[]> {
  return (await listFolderContents(folderId, key)).photos;
}

export interface FolderContents {
  folders: DriveFolder[];
  photos: DrivePhoto[];
}

// Photo files Drive sometimes stores with a generic type (camera RAW,
// HEIC, or uploads tagged application/octet-stream).
const IMAGE_EXT =
  /\.(jpe?g|jfif|png|gif|webp|bmp|tiff?|heic|heif|avif|dng|cr2|cr3|nef|nrw|arw|srf|sr2|orf|rw2|raf|pef|srw|x3f|3fr|iiq|erf|kdc|mrw)$/i;

function isImage(mimeType: string | undefined, name: string): boolean {
  return (mimeType ?? '').startsWith('image/') || IMAGE_EXT.test(name);
}

/**
 * One listing: the direct sub-folders and images of a folder. Shortcuts
 * are followed to the folder or image they point at.
 */
export async function listFolderContents(
  folderId: string,
  key: string,
): Promise<FolderContents> {
  const q = `'${folderId}' in parents and trashed = false`;
  const files = await listFiles(q, key);
  const folders: DriveFolder[] = [];
  const photos: DrivePhoto[] = [];

  for (const f of files) {
    const target = f.mimeType === SHORTCUT_MIME ? f.shortcutDetails : undefined;
    const id = target?.targetId ?? f.id;
    const mime = target ? target.targetMimeType : f.mimeType;
    if (mime === FOLDER_MIME) {
      folders.push({ id, name: f.name });
    } else if (mime !== SHORTCUT_MIME && isImage(mime, f.name)) {
      photos.push(toPhoto({ ...f, id }));
    }
  }

  folders.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  return { folders, photos };
}

export interface FolderTreeSummary {
  /** Number of sub-folders at every depth (the root itself is not counted). */
  folders: number;
  /** Number of images at every depth, including the root. */
  photos: number;
  /** First image found (root first, then breadth-first), if any. */
  firstPhoto: DrivePhoto | null;
}

/**
 * Visit every folder in a tree, to any depth, calling `visit` with each
 * folder's direct contents (the root included). Folders are fetched
 * breadth-first a few at a time; a visited set guards against revisiting.
 */
export async function walkFolderTree(
  rootId: string,
  key: string,
  visit: (folderId: string, contents: FolderContents) => void,
): Promise<void> {
  const CONCURRENCY = 5;
  const seen = new Set<string>([rootId]);
  let queue: string[] = [rootId];

  while (queue.length) {
    const next: string[] = [];
    for (let i = 0; i < queue.length; i += CONCURRENCY) {
      const batch = queue.slice(i, i + CONCURRENCY);
      const results = await Promise.all(
        batch.map((id) => listFolderContents(id, key)),
      );
      results.forEach((r, j) => {
        visit(batch[j], r);
        for (const f of r.folders) {
          if (seen.has(f.id)) continue;
          seen.add(f.id);
          next.push(f.id);
        }
      });
    }
    queue = next;
  }
}

/** Every image in a folder and all of its sub-folders, at any depth. */
export async function listImagesDeep(
  folderId: string,
  key: string,
): Promise<DrivePhoto[]> {
  const all: DrivePhoto[] = [];
  await walkFolderTree(folderId, key, (_id, r) => all.push(...r.photos));
  return all;
}

/** Walk a folder tree to any depth and summarise it. */
export async function summarizeFolderTree(
  rootId: string,
  key: string,
): Promise<FolderTreeSummary> {
  const summary: FolderTreeSummary = { folders: -1, photos: 0, firstPhoto: null };
  await walkFolderTree(rootId, key, (_id, r) => {
    summary.folders += 1; // root visited first, so it ends up uncounted
    summary.photos += r.photos.length;
    if (!summary.firstPhoto && r.photos.length) summary.firstPhoto = r.photos[0];
  });
  summary.folders = Math.max(0, summary.folders);
  return summary;
}

/* ------------------------------------------------------------------ */
/* Save selected photos straight into a folder, one original file each  */
/* ------------------------------------------------------------------ */

interface FolderWritable {
  write: (data: Blob) => Promise<void>;
  close: () => Promise<void>;
}
interface FolderFile {
  createWritable: () => Promise<WritableStream<Uint8Array> & FolderWritable>;
}
interface FolderDir {
  getDirectoryHandle: (name: string, opts?: { create?: boolean }) => Promise<FolderDir>;
  getFileHandle: (name: string, opts?: { create?: boolean }) => Promise<FolderFile>;
}

/** Fetch one photo at full quality from the server (one request per photo). */
async function fetchOriginal(file: ZipFile, albumId?: number): Promise<Response> {
  const res = await fetch(`${BACKEND_BASE}/api/photos/file`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: '*/*',
      ...authHeader(albumId),
    },
    body: JSON.stringify({
      file_id: file.file_id,
      file_name: file.file_name ?? file.file_id,
    }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res;
}

/** Give each file a unique, safe name inside the folder. */
function uniqueFileNames(files: ZipFile[]): string[] {
  const used = new Set<string>();
  return files.map((f) => {
    const base = ensureImageExt((f.file_name ?? f.file_id).replace(/[\\/:*?"<>|]+/g, '_'));
    let name = base;
    let n = 2;
    const dot = base.lastIndexOf('.');
    while (used.has(name)) {
      name = dot > 0 ? `${base.slice(0, dot)}_${n}${base.slice(dot)}` : `${base}_${n}`;
      n++;
    }
    used.add(name);
    return name;
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Save the given photos at full quality into one folder. In Chrome and Edge
 * the user picks the folder, and the files are written there directly. Other
 * browsers save each photo as a separate download. Each photo is retried up
 * to three times. Returns how many were saved and which ones failed.
 *
 * Call this straight from a click: the folder picker needs the click.
 */
export async function downloadPhotosToFolder(
  files: ZipFile[],
  folderName: string,
  albumId?: number,
  onProgress?: (done: number, total: number) => void,
): Promise<{ saved: number; failed: string[] }> {
  if (!BACKEND_BASE) {
    throw new Error('Downloads need the backend API (set VITE_API_BASE_URL in the build).');
  }
  if (files.length === 0) throw new Error('No photos selected.');

  const names = uniqueFileNames(files);
  const picker = (window as unknown as {
    showDirectoryPicker?: (opts?: { mode?: string }) => Promise<FolderDir>;
  }).showDirectoryPicker;

  const failed: string[] = [];
  let saved = 0;
  let finished = 0;
  const report = () => onProgress?.(finished, files.length);

  if (picker) {
    // Must be the first await, so the click still counts as user action.
    const root = await picker.call(window, { mode: 'readwrite' });
    const safeFolder = folderName.replace(/[\\/:*?"<>|]+/g, '_').trim() || 'Photos';
    const dir = await root.getDirectoryHandle(safeFolder, { create: true });

    let next = 0;
    const worker = async () => {
      while (next < files.length) {
        const i = next++;
        let ok = false;
        for (let attempt = 1; attempt <= 3 && !ok; attempt++) {
          try {
            const res = await fetchOriginal(files[i], albumId);
            const handle = await dir.getFileHandle(names[i], { create: true });
            const writable = await handle.createWritable();
            if (res.body) {
              await res.body.pipeTo(writable);
            } else {
              await writable.write(await res.blob());
              await writable.close();
            }
            ok = true;
          } catch {
            await sleep(1500 * attempt);
          }
        }
        finished++;
        if (ok) saved++;
        else failed.push(names[i]);
        report();
      }
    };
    await Promise.all(Array.from({ length: 3 }, worker));
    return { saved, failed };
  }

  // Fallback for browsers without folder access: one download per photo.
  for (let i = 0; i < files.length; i++) {
    let blob: Blob | null = null;
    for (let attempt = 1; attempt <= 3 && !blob; attempt++) {
      try {
        blob = await (await fetchOriginal(files[i], albumId)).blob();
      } catch {
        await sleep(1500 * attempt);
      }
    }
    finished++;
    if (blob) {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = names[i];
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      saved++;
    } else {
      failed.push(names[i]);
    }
    report();
  }
  return { saved, failed };
}
