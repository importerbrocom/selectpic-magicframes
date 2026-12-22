// Album cover preparation in the browser.
//
// The server has no image tools, so each cover is resized and encoded as a
// JPEG here before upload. The longest side is at most COVER_LONG_SIDE px and
// the aspect ratio is kept. JPEG XL is decoded with a WebAssembly decoder that
// loads only when a .jxl file is chosen, because most browsers cannot display
// JPEG XL.

export const COVER_LONG_SIDE = 1800;
export const COVER_MIN_LONG_SIDE = 1200;
export const COVER_MAX_INPUT_MB = 15;
export const COVER_FORMATS = 'JPEG, PNG, WebP, JPEG XL (.jxl)';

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
  width: number;
  height: number;
}

/**
 * Resize so the longest side is at most COVER_LONG_SIDE, keep the aspect
 * ratio, and encode as JPEG. Rejects photos below COVER_MIN_LONG_SIDE.
 */
export async function prepareCover(file: File): Promise<PreparedCover> {
  if (!isCoverFile(file)) {
    throw new Error(
      `Choose a ${COVER_FORMATS} file, up to ${COVER_MAX_INPUT_MB} MB.`,
    );
  }

  const { source, width, height } = await loadSource(file);
  const longest = Math.max(width, height);
  if (longest < COVER_MIN_LONG_SIDE) {
    throw new Error(
      `This photo is ${width} × ${height} px. The minimum is ${COVER_MIN_LONG_SIDE} px on the longest side.`,
    );
  }

  const scale = Math.min(1, COVER_LONG_SIDE / longest);
  const outW = Math.round(width * scale);
  const outH = Math.round(height * scale);

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('This browser cannot prepare images.');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, width, height, 0, 0, outW, outH);

  let blob = await encode(canvas, 0.85);
  if (blob.size > MAX_OUTPUT_BYTES) blob = await encode(canvas, 0.7);

  return { blob, width: outW, height: outH };
}
