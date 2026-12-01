(() => {
  const MAX_DIMENSION = 1024;
  const ALPHA_THRESHOLD = 8;

  function packAlpha(rgba, width, height) {
    const bits = new Uint8Array(Math.ceil(width * height / 8));
    for (let index = 0; index < width * height; index++) {
      if (rgba[index * 4 + 3] > ALPHA_THRESHOLD) bits[index >> 3] |= 1 << (index & 7);
    }
    return { width, height, bits };
  }

  function validMask(mask, max = MAX_DIMENSION) {
    return [mask?.width, mask?.height].every((size) => Number.isInteger(size) && size > 0 && size <= max)
      && mask.bits instanceof Uint8Array && mask.bits.length === Math.ceil(mask.width * mask.height / 8);
  }

  function contains(rect, x, y, pad = 0) {
    return rect && x >= rect.x - pad && y >= rect.y - pad
      && x < rect.x + rect.width + pad && y < rect.y + rect.height + pad;
  }

  function hitMask(mask, rect, clip, x, y) {
    if (!mask || !contains(clip, x, y) || !contains(rect, x, y)) return false;
    const column = Math.floor((x - rect.x) * mask.width / rect.width);
    const row = Math.floor((y - rect.y) * mask.height / rect.height);
    const index = row * mask.width + column;
    return Boolean(mask.bits[index >> 3] & (1 << (index & 7)));
  }

  function hitsUI(rect, x, y) {
    if (!contains(rect, x, y)) return false;
    const radius = Math.min(rect.radius || 0, rect.width / 2, rect.height / 2);
    if (!radius) return true;
    const dx = Math.max(0, radius - Math.min(x - rect.x, rect.x + rect.width - x));
    const dy = Math.max(0, radius - Math.min(y - rect.y, rect.y + rect.height - y));
    return dx * dx + dy * dy <= radius * radius;
  }

  const api = { MAX_DIMENSION, packAlpha, validMask, contains, hitMask, hitsUI };
  if (typeof module !== "undefined") module.exports = api;
  else window.DesktopPetHitMask = api;
})();
