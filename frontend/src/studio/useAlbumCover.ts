import { useEffect, useState } from 'react';
import {
  bestImageUrl,
  getApiKey,
  normalizeCoverUrl,
  summarizeFolderTree,
} from './drive';
import type { Album } from './types';

/**
 * Resolve a single cover image URL for an album, used as the background on the
 * client gate and hero. Order of preference:
 *   1. the album's stored cover,
 *   2. the first image found in the album's Drive folder (searching nested
 *      sub-folders),
 *   3. '' (callers fall back to the themed stock image).
 */
export function useAlbumCover(album: Album): string {
  const stored = normalizeCoverUrl(album.cover);
  const [cover, setCover] = useState(stored);

  useEffect(() => {
    let cancelled = false;
    const key = getApiKey();

    async function fromDrive() {
      if (!album.driveFolderId || !key) {
        if (!cancelled) setCover('');
        return;
      }
      try {
        // First image anywhere in the folder tree, at any nesting depth.
        const { firstPhoto } = await summarizeFolderTree(album.driveFolderId, key);
        if (!cancelled && firstPhoto) setCover(bestImageUrl(firstPhoto, 3200));
      } catch {
        // Ignore — caller falls back to the stock image.
      }
    }

    if (stored) {
      // Use the stored cover only if it actually loads; otherwise fall back
      // to the first Drive photo instead of a blank background.
      setCover(stored);
      const probe = new Image();
      probe.referrerPolicy = 'no-referrer';
      probe.onerror = () => void fromDrive();
      probe.src = stored;
    } else {
      void fromDrive();
    }

    return () => {
      cancelled = true;
    };
  }, [stored, album.driveFolderId]);

  return cover;
}
