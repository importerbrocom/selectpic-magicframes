// Album cover preparation in the browser.
//
// Every cover is cropped to 3:2 and resized to the recommended size, then
// encoded as JPEG. The server has no image tools, so this step is required.
// JPEG XL is decoded here with a WebAssembly decoder that loads only when a
// .jxl file is chosen, because most browsers cannot display JPEG XL.

export const COVER_WIDTH = 2400;
export const COVER_HEIGHT = 1600;
export const COVER_RECOMMENDED = '2400 × 1600 px (3:2)';
export const COVER_FORMATS = 'JPEG, PNG, WebP or JPEG XL';
export const COVER_MAX_INPUT_MB = 25;

const MAX_OUTPUT_BYTES = 4.5 * 1024 * 1024;

export function isCoverFile(file: File): boolean {
  if (file.size > COVER_MAX_INPUT_MB * 1024 * 1024) return false;
  return (
    /\.(jpe?g|png|webp|jxl)$/i.test(file.name) ||
    /^image\/(jpeg|png|webp|jxl)$/i.test(file.type)
  );
}

function isJxl(file: File): boolean {
  return /\.jxl$/i.test(file.name) || file.type.toLowerCase() === 'image/jxl';
}

/** Returns a drawable source. JPEG XL is decoded to pixels first. */
async function loadSource(
  file: File,
): Promise<{ source: CanvasImageSource; width: number; height: number }> {
  if (isJxl(file)) {
    // Decoder only: the package's encoder uses a worker format Vite can't bundle.
    const { default: decode } = await import('@jsquash/jxl/decode');
    const pixels = await decode(await file.arrayBuffer());
    if (!pixels) throw new Error('This JPEG XL file could not be read.');
    const canvas = document.createElement('canvas');
    canvas.width = pixels.width;
    canvas.height = pixels.height;
    canvas.getContext('2d')?.putImageData(pixels, 0, 0);
    return { source: canvas, width: pixels.width, height: pixels.height };
  }
  const bitmap = await createImageBitmap(file);
  return { source: bitmap, width: bitmap.width, height: bitmap.height };
}

function encode(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('Could not create the JPEG.'))),
      'image/jpeg',
      quality,
    );
  });
}

export interface PreparedCover {
  blob: Blob;
  /** Original size, so the admin can be warned about small photos. */
  sourceWidth: number;
  sourceHeight: number;
}

/**
 * Crop to 3:2 (centred), resize to COVER_WIDTH × COVER_HEIGHT, and encode as
 * JPEG. Lowers the quality if the result is larger than the upload limit.
 */
export async function prepareCover(file: File): Promise<PreparedCover> {
  if (!isCoverFile(file)) {
    throw new Error(
      `Choose a ${COVER_FORMATS} file, up to ${COVER_MAX_INPUT_MB} MB.`,
    );
  }

  const { source, width, height } = await loadSource(file);
  const scale = Math.max(COVER_WIDTH / width, COVER_HEIGHT / height);
  const cropW = COVER_WIDTH / scale;
  const cropH = COVER_HEIGHT / scale;
  const sx = (width - cropW) / 2;
  const sy = (height - cropH) / 2;

  const canvas = document.createElement('canvas');
  canvas.width = COVER_WIDTH;
  canvas.height = COVER_HEIGHT;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('This browser cannot prepare images.');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, sx, sy, cropW, cropH, 0, 0, COVER_WIDTH, COVER_HEIGHT);

  let blob = await encode(canvas, 0.82);
  if (blob.size > MAX_OUTPUT_BYTES) blob = await encode(canvas, 0.7);

  return { blob, sourceWidth: width, sourceHeight: height };
}
