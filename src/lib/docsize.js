// Estimate Firestore stored document size (documented formula) so the app can refuse BEFORE saving.
// Name size = utf8 bytes + 1; string = utf8 + 1; bytes = length; int/float/timestamp = 8; bool/null = 1;
// array/map = sum of children (+ names for maps); doc name + 32 bytes overhead.
export const MAX_DOC_BYTES = 1_048_576, MAX_IMAGE_BYTES = 900 * 1024, MAX_IMAGES = 2;
const u8 = s => new TextEncoder().encode(s).length;
function val(v) {
  if (v === null || typeof v === 'boolean') return 1;
  if (typeof v === 'number' || v instanceof Date) return 8;
  if (typeof v === 'string') return u8(v) + 1;
  if (v instanceof Uint8Array) return v.length;
  if (Array.isArray(v)) return v.reduce((a, x) => a + val(x), 0);
  return Object.entries(v).reduce((a, [k, x]) => a + u8(k) + 1 + val(x), 0);
}
export const estimateDocBytes = (docPath, data) => u8(docPath) + 16 + 32 + val(data);
export function checkImages(images) {
  if (images.length < 1 || images.length > MAX_IMAGES) return { ok: false, reason: 'image_count' };
  for (const img of images) {
    if (img.length > MAX_IMAGE_BYTES) return { ok: false, reason: 'image_too_large' };
    if (estimateDocBytes('households/x/proofs/p_x/images/0', { data: img, mime: 'image/jpeg' }) > MAX_DOC_BYTES) return { ok: false, reason: 'doc_too_large' };
  }
  return { ok: true };
}
