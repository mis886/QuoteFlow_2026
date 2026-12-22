// Phone photos before upload (2026-12-22, Bhiwandi Inward): shrink big images so they fit the
// 10 MB storage limit and upload quickly on mobile data.
//
// An image is redrawn as a JPEG (longest side ≤ MAX_SIDE, quality QUALITY) when it is bigger than
// SHRINK_ABOVE bytes, or when its type is not one storage accepts (e.g. HEIC that the browser can
// still decode). PDFs and small JPG / PNG / WebP files are returned unchanged.

const MAX_SIDE = 2000;
const QUALITY = 0.82;
const SHRINK_ABOVE = 1.5 * 1024 * 1024;
const STORAGE_IMAGE_TYPES = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];

export const isImageFile = (f: File) => f.type.startsWith('image/') || /\.(jpe?g|png|webp|heic|heif)$/i.test(f.name);

async function decode(file: File): Promise<{ draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void; w: number; h: number; done: () => void }> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bmp = await createImageBitmap(file);
      return { draw: (c, w, h) => c.drawImage(bmp, 0, 0, w, h), w: bmp.width, h: bmp.height, done: () => bmp.close() };
    } catch { /* fall back to <img> */ }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    return { draw: (c, w, h) => c.drawImage(img, 0, 0, w, h), w: img.naturalWidth, h: img.naturalHeight, done: () => URL.revokeObjectURL(url) };
  } catch (e) { URL.revokeObjectURL(url); throw e; }
}

/** The file to upload: a smaller JPEG for big / unusual images, else the file itself. */
export async function compressImage(file: File): Promise<File> {
  if (!isImageFile(file)) return file;
  const okType = STORAGE_IMAGE_TYPES.includes(file.type.toLowerCase());
  if (okType && file.size <= SHRINK_ABOVE) return file;
  let src;
  try { src = await decode(file); }
  catch {
    if (okType) return file;
    throw new Error(`“${file.name}” can’t be read as a photo — please choose a JPG or PNG.`);
  }
  try {
    const scale = Math.min(1, MAX_SIDE / Math.max(src.w, src.h));
    const w = Math.max(1, Math.round(src.w * scale)), h = Math.max(1, Math.round(src.h * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return file;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
    src.draw(ctx, w, h);
    const blob = await new Promise<Blob | null>(res => canvas.toBlob(res, 'image/jpeg', QUALITY));
    if (!blob) return file;
    // Keep the original when it was already a smaller, accepted file.
    if (okType && blob.size >= file.size) return file;
    return new File([blob], file.name.replace(/\.[^.]+$/, '') + '.jpg', { type: 'image/jpeg', lastModified: Date.now() });
  } finally { src.done(); }
}
