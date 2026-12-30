import { useMemo, useRef, useState } from 'react';
import { BrandMark } from './BrandMark';
import { SocialIcons } from './SocialIcons';
import { selectionCounts } from './helpers';
import { useDriveGallery } from './useDriveGallery';
import { useAlbumCover } from './useAlbumCover';
import { bestImageUrl, downloadPhotosToFolder, downloadSinglePhoto } from './drive';
import type { DrivePhoto } from './drive';
import type { Album, PhotoFilter, SelectionType } from './types';

interface ClientViewProps {
  album: Album;
  onMark: (photoId: string, type: SelectionType) => void;
  onSubmit: () => void;
  showToast: (msg: string) => void;
}

const FILTERS: { key: PhotoFilter; label: string }[] = [
  { key: 'all', label: 'All photos' },
  { key: 'selected', label: 'Selected' },
  { key: 'unselected', label: 'Unselected' },
];

const MARKS: { type: SelectionType; label: string }[] = [
  { type: 'bride', label: '♡ Bride' },
  { type: 'groom', label: '◇ Groom' },
  { type: 'both', label: '✦ Both' },
];

export function ClientView({
  album,
  onMark,
  onSubmit,
  showToast,
}: ClientViewProps) {
  const gallery = useDriveGallery(album);
  const albumCover = useAlbumCover(album);
  const [filter, setFilter] = useState<PhotoFilter>('all');
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [downloadingAll, setDownloadingAll] = useState(false);

  // Downloads are available by default (admin no longer toggles this).
  const canDownload = album.allowDownload !== false;

  async function downloadOne(p: DrivePhoto) {
    if (!album.driveFolderId) return;
    setDownloadingId(p.id);
    try {
      // Single photo downloads the image directly.
      await downloadSinglePhoto(p.id, p.name, album.id);
    } catch (e) {
      showToast((e as Error).message);
    } finally {
      setDownloadingId(null);
    }
  }

  // Save every photo in the currently active event folder.
  async function downloadAllInEvent() {
    if (!album.driveFolderId || downloadingAll) return;
    const files = gallery.photos.map((p) => ({
      file_id: p.id,
      file_name: p.name,
    }));
    if (files.length === 0) {
      showToast('No photos to download in this event yet.');
      return;
    }
    setDownloadingAll(true);
    const eventLabel = activeFolderName || 'photos';
    showToast(
      `Saving ${files.length} photo${files.length === 1 ? '' : 's'} in ${eventLabel}…`,
    );
    try {
      const result = await downloadPhotosToFolder(
        files.map((f) => ({ file_id: f.file_id, file_name: f.file_name })),
        `${album.name} - ${eventLabel}`,
        album.id,
        (done, total) => showToast(`Saving photos… ${done} of ${total}`),
      );
      showToast(
        result.failed.length === 0
          ? (result.folder ? `All ${result.saved} photos saved to the folder.` : `All ${result.saved} photos downloaded to your Downloads folder.`)
          : `Saved ${result.saved}. ${result.failed.length} failed: ${result.failed.slice(0, 5).join(', ')}${result.failed.length > 5 ? '…' : ''}`,
      );
    } catch (e) {
      showToast((e as Error).message);
    } finally {
      setDownloadingAll(false);
    }
  }
  const [zoomId, setZoomId] = useState<string | null>(null);
  const zoomRef = useRef<HTMLDivElement>(null);
  /** Browser full-screen mode for the zoom view (Esc also exits). */
  function toggleFullscreen() {
    if (document.fullscreenElement) {
      void document.exitFullscreen();
    } else {
      void zoomRef.current?.requestFullscreen?.();
    }
  }
  const [confirming, setConfirming] = useState(false);

  const counts = selectionCounts(album);
  const total = counts.bride + counts.groom + counts.both;

  const activeFolderName = gallery.activeFolderName;

  // Hero background: resolved album cover, else the first loaded gallery photo.
  const heroImage = albumCover || gallery.photos[0]?.url || '';

  const visiblePhotos = useMemo(() => {
    let list = gallery.photos;
    if (filter === 'selected') list = list.filter((p) => album.selections[p.id]);
    if (filter === 'unselected')
      list = list.filter((p) => !album.selections[p.id]);
    return list;
  }, [gallery.photos, filter, album.selections]);

  // Photo shown in the split view. Defaults to the first visible photo.
  const [previewId, setPreviewId] = useState<string | null>(null);
  const previewPhoto: DrivePhoto | null =
    visiblePhotos.find((p) => p.id === previewId) ?? visiblePhotos[0] ?? null;
  const previewMark = previewPhoto ? album.selections[previewPhoto.id] : undefined;
  const previewIdx = previewPhoto
    ? visiblePhotos.findIndex((p) => p.id === previewPhoto.id)
    : -1;
  function stepPreview(d: number) {
    const n = visiblePhotos.length;
    if (n < 2 || previewIdx < 0) return;
    setPreviewId(visiblePhotos[(previewIdx + d + n) % n].id);
  }
  const gridThumbSrc = (p: DrivePhoto) =>
    album.driveFolderId ? bestImageUrl(p, 300) : (p.thumbnail ?? p.url);

  const zoomPhoto: DrivePhoto | null = zoomId
    ? (gallery.photos.find((p) => p.id === zoomId) ?? null)
    : null;

  function handleSubmit() {
    if (album.locked) return;
    if (Object.keys(album.selections).length === 0) {
      showToast('Select at least one photo before submitting.');
      return;
    }
    setConfirming(true);
  }

  function confirmSubmit() {
    setConfirming(false);
    onSubmit();
  }

  return (
    <section id="clientView">
      <header className="clientHeader">
        <a
          className="clientBrand"
          href="https://magicframes.co.in"
          target="_blank"
          rel="noopener noreferrer"
        >
          <BrandMark src="/logotrans.png" imgClassName="headerLogo" />
          <div className="brandName">magicframes.co.in</div>
        </a>
        <div className="clientHeadRight">
          <SocialIcons />
        </div>
      </header>

      <div
        className="clientHero"
        style={
          heroImage
            ? {
                backgroundImage: `linear-gradient(#06080591,#060805a8), url('${heroImage}')`,
              }
            : undefined
        }
      >
        <div>
          <div className="eyebrow">A STORY IN EVERY FRAME</div>
          <h1 className="script">{album.name}</h1>
          <p>{album.subtitle.toUpperCase()}</p>
        </div>
      </div>

      <main className="clientBody">
        {album.locked && (
          <div className="lockBanner">
            ✓ Final selections have been submitted and locked. Contact Magic Frames
            if you need a change.
          </div>
        )}

        <div className="welcomeRow">
          <div>
            <div className="eyebrow">YOUR PRIVATE ALBUM</div>
            <h2>Choose the moments that matter</h2>
            <div className="muted tiny" style={{ color: '#aaa' }}>
              {album.subtitle} · Mark each photograph for the bride, groom or both.
            </div>
          </div>
          <div className="selectionStats">
            <span className="countPill">
              Bride <b>{counts.bride}</b>
            </span>
            <span className="countPill">
              Groom <b>{counts.groom}</b>
            </span>
            <span className="countPill">
              Both <b>{counts.both}</b>
            </span>
            <span className="countPill">
              Total <b>{total}</b>
            </span>
          </div>
        </div>

        {gallery.error && (
          <div className="lockBanner" style={{ borderColor: '#7a3b3b', color: '#e6a0a0', background: '#211313' }}>
            Could not load photos from Google Drive: {gallery.error}
          </div>
        )}

        <div className="folderBar">
          {gallery.loadingFolders ? (
            <span className="muted tiny">Loading events…</span>
          ) : gallery.levels.length === 0 ? (
            <span className="muted tiny">No event folders found.</span>
          ) : (() => {
            const tabs = (row: (typeof gallery.levels)[number], level: number) =>
              row.folders.map((f) => (
                <button
                  key={f.id}
                  className={'folderTab' + (f.id === row.activeId ? ' active' : '')}
                  onClick={() => gallery.selectFolder(level, f.id)}
                >
                  {f.name}
                </button>
              ));
            // One level renders exactly as before; nested levels stack as rows.
            if (gallery.levels.length === 1) return tabs(gallery.levels[0], 0);
            return (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0 }}>
                {gallery.levels.map((row, level) => (
                  <div key={level} style={{ display: 'flex', gap: 10, overflow: 'auto' }}>
                    {tabs(row, level)}
                  </div>
                ))}
              </div>
            );
          })()}
        </div>

        <div className="galleryToolbar">
          <h3>{activeFolderName ? activeFolderName + ' photographs' : 'Photographs'}</h3>
          <div className="toolbarRight">
            {canDownload && album.driveFolderId && (
              <button
                className="btn outline downloadAllBtn"
                onClick={downloadAllInEvent}
                disabled={downloadingAll || gallery.loadingPhotos}
                title={
                  activeFolderName
                    ? 'Download all photos in ' + activeFolderName
                    : 'Download all photos in this event'
                }
              >
                {downloadingAll ? 'Preparing…' : '⭳ Download all photos'}
              </button>
            )}
            <div className="filterButtons">
              {FILTERS.map((f) => (
                <button
                  key={f.key}
                  className={'filterBtn' + (filter === f.key ? ' active' : '')}
                  onClick={() => setFilter(f.key)}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="pageSplit">
          <div className="pageSplitThumbs">
            {gallery.loadingPhotos ? (
              <div className="empty" style={{ gridColumn: '1/-1', color: '#aaa' }}>
                Loading photos…
              </div>
            ) : visiblePhotos.length === 0 ? (
              <div className="empty" style={{ gridColumn: '1/-1', color: '#aaa' }}>
                No photos in this view yet.
              </div>
            ) : (
              visiblePhotos.map((p) => (
                <div key={p.id} className="splitThumbWrap">
                  <button
                    className={
                      'splitThumb' +
                      (p.id === previewPhoto?.id ? ' active' : '') +
                      (album.selections[p.id] ? ' marked' : '')
                    }
                    onClick={() => setPreviewId(p.id)}
                    aria-label={p.name}
                    title={p.name}
                  >
                    <img
                      src={gridThumbSrc(p)}
                      alt=""
                      loading="lazy"
                      referrerPolicy="no-referrer"
                    />
                    <span className="thumbCheck" aria-hidden="true">
                      {album.selections[p.id] ? '✓' : ''}
                    </span>
                    <span className="thumbHeart" aria-hidden="true">
                      {album.selections[p.id] ? '♥' : '♡'}
                    </span>
                  </button>
                  {canDownload && album.driveFolderId && (
                    <button
                      type="button"
                      className="thumbDl"
                      aria-label={'Download ' + p.name}
                      title="Download"
                      disabled={downloadingId === p.id}
                      onClick={() => downloadOne(p)}
                    >
                      {downloadingId === p.id ? '…' : '⭳'}
                    </button>
                  )}
                </div>
              ))
            )}
          </div>

          {previewPhoto && (
            <div className="pageSplitMain">
              <div className="splitTop">
                <span className="splitName">
                  {previewPhoto.name}
                  {previewMark ? ' · ' + previewMark.toUpperCase() : ''}
                </span>
                <div className="splitNav">
                  <button
                    className="splitIconBtn"
                    onClick={() => stepPreview(-1)}
                    disabled={visiblePhotos.length < 2}
                    aria-label="Previous photo"
                  >
                    ←
                  </button>
                  <span className="splitCount">
                    {previewIdx + 1} / {visiblePhotos.length}
                  </span>
                  <button
                    className="splitIconBtn"
                    onClick={() => stepPreview(1)}
                    disabled={visiblePhotos.length < 2}
                    aria-label="Next photo"
                  >
                    →
                  </button>
                  <button
                    className="splitIconBtn"
                    onClick={() => setZoomId(previewPhoto.id)}
                    aria-label="Zoom photo"
                    title="Zoom"
                  >
                    ⌕
                  </button>
                </div>
              </div>
              <div className="pageSplitImage">
                <img
                  className="photoOpen"
                  src={previewPhoto.url}
                  alt={previewPhoto.name}
                  referrerPolicy="no-referrer"
                  role="button"
                  tabIndex={0}
                  title="Open full screen"
                  onClick={() => setZoomId(previewPhoto.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setZoomId(previewPhoto.id);
                    }
                  }}
                />
              </div>
              <div className="splitActions">
                {canDownload && album.driveFolderId && (
                  <button
                    className="splitDownload"
                    onClick={() => downloadOne(previewPhoto)}
                    disabled={downloadingId === previewPhoto.id}
                  >
                    {downloadingId === previewPhoto.id
                      ? 'Preparing…'
                      : '⭳ Download photo'}
                  </button>
                )}
                <div className="markRow splitMarks">
                  {MARKS.map((m) => (
                    <button
                      key={m.type}
                      className={
                        'markBtn ' +
                        m.type +
                        (previewMark === m.type ? ' selected' : '')
                      }
                      disabled={album.locked}
                      onClick={() => onMark(previewPhoto.id, m.type)}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="bottomSubmit">
          <div>
            <strong
              className="serif"
              style={{ fontSize: 19, fontWeight: 400 }}
            >
              Ready to finalise?
            </strong>
            <p>
              Review your selections before submitting. This will lock edits for
              this album.
            </p>
          </div>
          <button
            className="btn goldbtn"
            disabled={album.locked}
            onClick={handleSubmit}
          >
            {album.locked
              ? 'SELECTIONS LOCKED ✓'
              : 'SUBMIT FINAL SELECTIONS →'}
          </button>
        </div>
      </main>

      <footer className="clientFooter">
        <BrandMark src="/logotrans.png" imgClassName="footerLogo" />
        <div>
          Captured with love ·{' '}
          <a
            className="gold"
            href="https://magicframes.co.in"
            target="_blank"
            rel="noopener noreferrer"
          >
            MAGICFRAMES.CO.IN
          </a>
        </div>
      </footer>

      {zoomPhoto && (() => {
        const idx = visiblePhotos.findIndex((p) => p.id === zoomPhoto.id);
        const count = visiblePhotos.length;
        const step = (d: number) => {
          if (count < 2) return;
          setZoomId(visiblePhotos[(idx + d + count) % count].id);
        };
        const thumbSrc = (p: DrivePhoto) =>
          album.driveFolderId ? bestImageUrl(p, 300) : (p.thumbnail ?? p.url);
        const mark = album.selections[zoomPhoto.id];
        return (
          <div
            className="modalBack fullView"
            onClick={(e) => {
              if (e.target === e.currentTarget) setZoomId(null);
            }}
          >
            <div className="modal zoomModal splitModal fullView" ref={zoomRef}>
              <div className="pageSplitThumbs">
                {visiblePhotos.map((p) => (
                  <button
                    key={p.id}
                    className={
                      'splitThumb' +
                      (p.id === zoomPhoto.id ? ' active' : '') +
                      (album.selections[p.id] ? ' marked' : '')
                    }
                    onClick={() => setZoomId(p.id)}
                    aria-label={p.name}
                  >
                    <img src={thumbSrc(p)} alt="" loading="lazy" referrerPolicy="no-referrer" />
                    <span className="thumbCheck" aria-hidden="true">
                      {album.selections[p.id] ? '✓' : ''}
                    </span>
                    <span className="thumbHeart" aria-hidden="true">
                      {album.selections[p.id] ? '♥' : '♡'}
                    </span>
                  </button>
                ))}
              </div>
              <div className="splitMain">
                <div className="splitTop">
                  <span className="splitName">
                    {zoomPhoto.name}
                    {mark ? ' · ' + mark.toUpperCase() : ''}
                  </span>
                  <div className="splitNav">
                    <button
                      className="splitIconBtn"
                      onClick={() => step(-1)}
                      disabled={count < 2}
                      aria-label="Previous photo"
                    >
                      ←
                    </button>
                    <span className="splitCount">
                      {idx + 1} / {count}
                    </span>
                    <button
                      className="splitIconBtn"
                      onClick={() => step(1)}
                      disabled={count < 2}
                      aria-label="Next photo"
                    >
                      →
                    </button>
                    <button
                      className="splitIconBtn"
                      onClick={toggleFullscreen}
                      aria-label="Full screen"
                      title="Full screen"
                    >
                      ⛶
                    </button>
                    <button
                      className="splitIconBtn"
                      onClick={() => setZoomId(null)}
                      aria-label="Close"
                    >
                      ×
                    </button>
                  </div>
                </div>
                <div className="splitImageWrap">
                  <img
                    src={zoomPhoto.url}
                    alt={zoomPhoto.name}
                    referrerPolicy="no-referrer"
                  />
                </div>
                <div className="splitActions">
                  {canDownload && album.driveFolderId && (
                    <button
                      className="splitDownload"
                      onClick={() => downloadOne(zoomPhoto)}
                      disabled={downloadingId === zoomPhoto.id}
                    >
                      {downloadingId === zoomPhoto.id ? 'Preparing…' : '⭳ Download photo'}
                    </button>
                  )}
                  <div className="markRow splitMarks">
                    {MARKS.map((m) => (
                      <button
                        key={m.type}
                        className={
                          'markBtn ' + m.type + (mark === m.type ? ' selected' : '')
                        }
                        disabled={album.locked}
                        onClick={() => onMark(zoomPhoto.id, m.type)}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {confirming && (
        <div className="modalBack">
          <div className="modal">
            <div className="modalHead">
              <h2>Submit final selections?</h2>
              <button className="closeBtn" onClick={() => setConfirming(false)}>
                ×
              </button>
            </div>
            <p>
              This will lock editing for <b>{album.name}</b>. The studio admin can
              then download Bride, Groom and Both lists separately.
            </p>
            <div className="selectionStats" style={{ margin: '18px 0' }}>
              <span className="countPill">
                Bride <b>{counts.bride}</b>
              </span>
              <span className="countPill">
                Groom <b>{counts.groom}</b>
              </span>
              <span className="countPill">
                Both <b>{counts.both}</b>
              </span>
            </div>
            <div
              style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}
            >
              <button
                className="btn outline"
                onClick={() => setConfirming(false)}
              >
                Go back
              </button>
              <button className="btn goldbtn" onClick={confirmSubmit}>
                Confirm &amp; lock
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

