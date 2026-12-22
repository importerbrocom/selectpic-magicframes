import { useState } from 'react';
import { apiConfigured, uploadAlbumCover } from './api';
import {
  COVER_FORMATS,
  COVER_MAX_INPUT_MB,
  COVER_RECOMMENDED,
  COVER_HEIGHT,
  COVER_WIDTH,
  prepareCover,
} from './coverImage';

interface CoverUploaderProps {
  /** Set once the album exists. Without it, the cover can't be uploaded yet. */
  albumId?: number;
  onUploaded: (coverUrl: string) => void;
  showToast: (msg: string) => void;
}

/** Upload a cover photo for an album. Converted to JPEG before sending. */
export function CoverUploader({ albumId, onUploaded, showToast }: CoverUploaderProps) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  async function onPick(file: File | undefined) {
    if (!file || albumId === undefined) return;
    setBusy(true);
    setNote(null);
    try {
      const prepared = await prepareCover(file);
      if (prepared.sourceWidth < COVER_WIDTH || prepared.sourceHeight < COVER_HEIGHT) {
        setNote(
          `This photo is ${prepared.sourceWidth} × ${prepared.sourceHeight} px, smaller than the recommended ${COVER_WIDTH} × ${COVER_HEIGHT} px. It may look soft.`,
        );
      }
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

  return (
    <div className="coverUploader">
      <div className="coverUploaderRow">
        <label className={'btn outline small' + (disabled ? ' disabled' : '')}>
          {busy ? 'Converting and uploading…' : 'Upload cover photo'}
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
      </div>
      <span className="muted tiny">
        Recommended size: <b>{COVER_RECOMMENDED}</b>. Formats: {COVER_FORMATS}.
        Up to {COVER_MAX_INPUT_MB} MB. Converted to JPEG automatically.
        {albumId === undefined
          ? ' Save the album first, then upload its cover from Edit.'
          : ''}
        {!apiConfigured() ? ' Uploads need the backend API.' : ''}
      </span>
      {note && <span className="muted tiny coverNote">{note}</span>}
    </div>
  );
}
