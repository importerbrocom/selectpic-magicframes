import { useEffect, useState } from 'react';
import { getApiKey, listFolderContents, listImagesDeep } from './drive';
import type { Album } from './types';

export interface AlbumEvent {
  /** Drive folder id for this event. */
  id: string;
  /** Event (sub-folder) name, e.g. "Engagement", "Wedding". */
  name: string;
  /** Set of Drive file ids that live in this event, for fast lookup. */
  fileIds: Set<string>;
}

export interface AlbumEventsState {
  events: AlbumEvent[];
  loading: boolean;
  error: string | null;
}

/**
 * List every event (sub-folder) of a Drive album together with the set of
 * image file ids in each, so the admin can group selected photos by event
 * (Engagement / Wedding / …) for per-event downloads. Photos in nested
 * sub-folders, at any depth, count toward their top-level event.
 *
 * Non-Drive (demo) albums resolve to an empty list.
 */
export function useAlbumEvents(album: Album): AlbumEventsState {
  const [events, setEvents] = useState<AlbumEvent[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const folderId = album.driveFolderId;

  useEffect(() => {
    if (!folderId) {
      setEvents([]);
      setError(null);
      return;
    }
    const key = getApiKey();
    if (!key) {
      setError('Google Drive is not configured.');
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);

    (async () => {
      try {
        // Event sub-folders, or the parent itself when there are none.
        // Each event includes photos from all of its nested sub-folders.
        const root = await listFolderContents(folderId, key);
        const resolved: AlbumEvent[] = [];

        for (const f of root.folders) {
          const imgs = await listImagesDeep(f.id, key);
          resolved.push({
            id: f.id,
            name: f.name,
            fileIds: new Set(imgs.map((i) => i.id)),
          });
        }

        // Photos directly in the parent (alongside event folders, or as the
        // whole album) form an "All Photos" event, as in the client gallery.
        if (!root.folders.length || root.photos.length) {
          resolved.push({
            id: folderId,
            name: 'All Photos',
            fileIds: new Set(root.photos.map((i) => i.id)),
          });
        }

        if (!cancelled) setEvents(resolved);
      } catch (e) {
        if (!cancelled) setError((e as Error).message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [folderId]);

  return { events, loading, error };
}
