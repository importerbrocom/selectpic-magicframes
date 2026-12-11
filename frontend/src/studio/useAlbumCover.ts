import { useEffect, useState } from 'react';
import { bestImageUrl, getApiKey, summarizeFolderTree } from './drive';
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
  const [cover, setCover] = useState(album.cover || '');

  useEffect(() => {
    // A stored cover wins immediately.
    if (album.cover) {
      setCover(album.cover);
      return;
    }
    const key = getApiKey();
    if (!album.driveFolderId || !key) {
      setCover('');
      return;
    }

    let cancelled = false;
    (async () => {
      try {
        // First image anywhere in the folder tree, at any nesting depth.
        const { firstPhoto } = await summarizeFolderTree(album.driveFolderId, key);
        if (!cancelled && firstPhoto) setCover(bestImageUrl(firstPhoto, 3200));
      } catch {
        // Ignore — caller falls back to the stock image.
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [album.cover, album.driveFolderId]);

  return cover;
}
