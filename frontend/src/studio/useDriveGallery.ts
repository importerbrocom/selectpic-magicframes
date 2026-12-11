import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  getApiKey,
  listFolderContents,
  type DrivePhoto,
  type FolderContents,
} from './drive';
import { photos as demoPhotos } from './data';
import type { Album } from './types';

export interface GalleryFolder {
  /** Stable key used for tab selection + image cache. */
  id: string;
  name: string;
}

/** One row of folder tabs. `activeId` is '' when none of them is open. */
export interface GalleryLevel {
  folders: GalleryFolder[];
  activeId: string;
}

export interface GalleryState {
  /** Rows of folder tabs, outermost first (one row per nesting level). */
  levels: GalleryLevel[];
  /** The folder whose photos are shown (the deepest open folder). */
  activeFolderId: string;
  activeFolderName: string;
  /** Open `id` in row `level`, closing everything nested below that row. */
  selectFolder: (level: number, id: string) => void;
  photos: DrivePhoto[];
  loadingFolders: boolean;
  loadingPhotos: boolean;
  error: string | null;
  /** True when this album is served from the bundled demo data. */
  isDemo: boolean;
}

/** Build the demo gallery (grouped by the seed album's event names). */
function demoFolders(album: Album): GalleryFolder[] {
  const names = album.events?.length
    ? album.events
    : [...new Set(demoPhotos.map((p) => p.folder))];
  return names.map((n) => ({ id: n, name: n }));
}

function demoPhotosFor(folderId: string): DrivePhoto[] {
  return demoPhotos
    .filter((p) => p.folder === folderId)
    .map((p) => ({
      id: p.id,
      name: p.name,
      url: p.url,
      thumbnail: p.url,
      hostedBase: null,
    }));
}

/**
 * Resolve an album's gallery. For Drive-backed albums it walks the folder
 * tree to any depth: each folder's sub-folders become a row of tabs and its
 * own images are shown in the grid. Contents are loaded on demand and cached.
 * For seed/demo albums it falls back to the bundled photos.
 */
export function useDriveGallery(album: Album): GalleryState {
  const isDemo = !album.driveFolderId;
  const apiKey = getApiKey();
  const rootId = album.driveFolderId;

  // Drive: ids of the open folders, outermost first (root itself excluded,
  // except for a flat folder, where the path is just [rootId]).
  const [path, setPath] = useState<string[]>([]);
  const [cache, setCache] = useState<Record<string, FolderContents>>({});
  const [error, setError] = useState<string | null>(null);
  // Demo: the open event.
  const [demoActive, setDemoActive] = useState('');

  const demoFolderList = useMemo(
    () => (isDemo ? demoFolders(album) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [isDemo, album.events?.join('|')],
  );

  // A stable identity for the *gallery structure* of this album. Only when
  // this changes (a genuinely different album / folder) do we reset — NOT
  // when the client marks a photo (which replaces the album object).
  const galleryKey = isDemo
    ? 'demo:' + (album.events?.join('|') ?? '')
    : 'drive:' + rootId;

  // Reset navigation when the gallery itself changes.
  useEffect(() => {
    setPath([]);
    setCache({});
    setError(null);
    setDemoActive(isDemo ? (demoFolderList[0]?.id ?? '') : '');
  }, [galleryKey, isDemo, demoFolderList]);

  const currentId = path.length ? path[path.length - 1] : rootId;
  const current = cache[currentId];

  // Fetch the current folder's contents (sub-folders + images), once.
  useEffect(() => {
    if (isDemo || !currentId) return;
    if (!apiKey) {
      setError(
        'Google Drive is not configured (missing VITE_GOOGLE_API_KEY build setting).',
      );
      return;
    }
    if (cache[currentId]) return;

    let cancelled = false;
    setError(null);
    listFolderContents(currentId, apiKey)
      .then((contents) => {
        if (!cancelled) setCache((c) => ({ ...c, [currentId]: contents }));
      })
      .catch((e: Error) => {
        if (!cancelled) setError(e.message);
      });
    return () => {
      cancelled = true;
    };
  }, [isDemo, currentId, apiKey, cache]);

  // Decide what to open once the current folder has loaded.
  useEffect(() => {
    if (isDemo || !current) return;
    const first = current.folders[0];

    if (path.length === 0) {
      // Top level: open the first sub-folder, or treat a folder with no
      // sub-folders as one flat gallery.
      setPath([first ? first.id : rootId]);
    } else if (first && currentId !== rootId && current.photos.length === 0) {
      // A folder holding only sub-folders: step into its first one so the
      // grid is never empty while photos exist deeper down.
      setPath((p) => [...p, first.id]);
    }
  }, [isDemo, current, path.length, currentId, rootId]);

  const selectFolder = useCallback(
    (level: number, id: string) => {
      if (isDemo) {
        setDemoActive(id);
        return;
      }
      setPath((p) => [...p.slice(0, level), id]);
    },
    [isDemo],
  );

  const levels = useMemo<GalleryLevel[]>(() => {
    if (isDemo) {
      return [{ folders: demoFolderList, activeId: demoActive }];
    }
    const rootContents = cache[rootId];
    if (!rootContents) return [];

    const rows: GalleryLevel[] = [];
    // Row 0: the root's sub-folders, then an "All Photos" tab for photos
    // sitting directly in the root (or as the only tab of a flat folder).
    const top: GalleryFolder[] = [...rootContents.folders];
    if (!top.length || rootContents.photos.length) {
      top.push({ id: rootId, name: 'All Photos' });
    }
    rows.push({ folders: top, activeId: path[0] ?? '' });

    // One more row for each open folder that has sub-folders of its own.
    for (let i = 0; i < path.length; i++) {
      if (path[i] === rootId) break;
      const sub = cache[path[i]]?.folders ?? [];
      if (sub.length) rows.push({ folders: sub, activeId: path[i + 1] ?? '' });
    }
    return rows;
  }, [isDemo, demoFolderList, demoActive, cache, rootId, path]);

  const activeFolderId = isDemo ? demoActive : path.length ? currentId : '';

  const activeFolderName = useMemo(() => {
    for (const row of levels) {
      const hit = row.folders.find((f) => f.id === activeFolderId);
      if (hit) return hit.name;
    }
    return '';
  }, [levels, activeFolderId]);

  const photos = useMemo<DrivePhoto[]>(() => {
    if (isDemo) return demoPhotosFor(demoActive);
    return current?.photos ?? [];
  }, [isDemo, demoActive, current]);

  return {
    levels,
    activeFolderId,
    activeFolderName,
    selectFolder,
    photos,
    loadingFolders: !isDemo && !!apiKey && !error && !cache[rootId],
    loadingPhotos: !isDemo && !!apiKey && !error && !!currentId && !current,
    error,
    isDemo,
  };
}
