import { useState } from 'react';
import { apiConfigured, uploadAlbumCover } from './api';
import { prepareCover } from './coverImage';

interface CoverUploaderProps {
  /** Set once the album exists. Without it, a file can't be uploaded yet. */
  albumId?: number;
  onUploaded: (coverUrl: string) => void;
  showToast: (msg: string) => void;
}

/** "Upload a file" control for the album cover. Converted to JPEG first. */
export function CoverUploader({ albumId, onUploaded, showToast }: CoverUploaderProps) {
  const [busy, setBusy] = useState(false);

  async function onPick(file: File | undefined) {
    if (!file || albumId === undefined) return;
    setBusy(true);
    try {
      const prepared = await prepareCover(file);
      const url = await uploadAlbumCover(albumId, prepared.blob);
      onUploaded(url);
      showToast('Cover photo saved.');
    } catch (e) {
      showToast((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const disabled = !apiConfigured() || albumId === undefined || busy;
  const hint =
    albumId === undefined
      ? 'Save the album first, then upload the cover.'
      : !apiConfigured()
        ? 'Uploads need the backend API.'
        : null;

  return (
    <div className="coverUploader">
      <label className={'btn outline small' + (disabled ? ' disabled' : '')}>
        {busy ? 'Converting and uploading…' : 'Choose file'}
        <input
          type="file"
          accept=".jpg,.jpeg,.png,.webp,.jxl,image/jpeg,image/png,image/webp,image/jxl"
          disabled={disabled}
          style={{ display: 'none' }}
          onChange={(e) => {
            void onPick(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
      </label>
      {hint && <span className="muted tiny">{hint}</span>}
    </div>
  );
}
