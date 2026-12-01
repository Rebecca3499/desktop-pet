(() => {
  const { MAX_DIMENSION, packAlpha, hitsUI: hitUIRegion, hitMask } = window.DesktopPetHitMask;
  const uiSelector = "#speech-card, #companion-input, #model-status, #pet-controls button:not(:disabled)";

  function region(element) {
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0
      ? { x: rect.left, y: rect.top, width: rect.width, height: rect.height } : null;
  }

  function create(canvas, api, getModelMask) {
    const modelStage = document.querySelector("#model-stage");
    const scratch = document.createElement("canvas");
    const pixels = scratch.getContext("2d", { willReadFrequently: true });
    const sprites = new Map();
    const images = new WeakMap();
    let imageId = 0;
    let maskId = 0;
    let current;
    let previous;
    let queued = false;
    let published;
    let previousMove;

    function spriteRegion() {
      const clip = region(canvas);
      if (!current || !clip) return null;
      const { bitmap, dx, dy, dw, dh } = current;
      const sx = clip.width / canvas.width;
      const sy = clip.height / canvas.height;
      return { bitmap, clip, rect: { x: clip.x + dx * sx, y: clip.y + dy * sy, width: dw * sx, height: dh * sy } };
    }

    function publish() {
      queued = false;
      const sprite = spriteRegion();
      const rect = region(modelStage);
      const model = rect ? { rect, mask: getModelMask() } : null;
      const ui = [...document.querySelectorAll(uiSelector)].flatMap((node) => {
        const style = getComputedStyle(node);
        const rect = region(node);
        return rect && style.visibility === "visible" ? [{ ...rect, radius: parseFloat(style.borderTopLeftRadius) || 0 }] : [];
      });
      published = { sprite, model, ui };
      const bitmap = sprite?.bitmap;
      api.updatePetHitRegions({ viewport: { width: innerWidth, height: innerHeight }, ui, model,
        sprite: sprite && { id: bitmap.id, rect: sprite.rect, clip: sprite.clip,
          ...(!bitmap.sent && { mask: bitmap.mask, evict: bitmap.evict }) } });
      if (bitmap) bitmap.sent = true;
    }

    function invalidate() {
      if (queued) return;
      queued = true;
      // A covered or pass-through window can have a suspended animation callback.
      queueMicrotask(publish);
    }

    function present(image, sx, sy, sw, sh, dx, dy, dw, dh) {
      if (!images.has(image)) images.set(image, ++imageId);
      const key = [images.get(image), sx, sy, sw, sh].join(":");
      if (previous && previous.key === key && previous.dx === dx && previous.dy === dy && previous.dw === dw && previous.dh === dh) return;
      previous = { key, dx, dy, dw, dh };
      let bitmap = sprites.get(key);
      if (bitmap) sprites.delete(key);
      else {
        const ratio = Math.min(1, MAX_DIMENSION / Math.max(sw, sh));
        scratch.width = Math.max(1, Math.round(sw * ratio));
        scratch.height = Math.max(1, Math.round(sh * ratio));
        try {
          pixels.drawImage(image, sx, sy, sw, sh, 0, 0, scratch.width, scratch.height);
          const rgba = pixels.getImageData(0, 0, scratch.width, scratch.height).data;
          bitmap = { id: ++maskId, mask: packAlpha(rgba, scratch.width, scratch.height) };
        } catch { bitmap = { id: ++maskId }; }
        if (sprites.size >= 64) {
          const [oldKey, old] = sprites.entries().next().value;
          sprites.delete(oldKey);
          bitmap.evict = old.id;
        }
      }
      sprites.set(key, bitmap);
      current = { bitmap, dx, dy, dw, dh };
      invalidate();
    }

    function hitsCharacter(x, y, fresh = true) {
      const sprite = fresh ? spriteRegion() : published?.sprite;
      const model = fresh ? { rect: region(modelStage), mask: getModelMask() } : published?.model;
      return hitMask(sprite?.bitmap.mask, sprite?.rect, sprite?.clip, x, y) || hitMask(model?.mask, model?.rect, model?.rect, x, y);
    }

    const hitsUI = (x, y) => published?.ui.some((rect) => hitUIRegion(rect, x, y));
    const hits = (x, y, fresh) => Boolean(hitsUI(x, y) || hitsCharacter(x, y, fresh));

    function spritePoint(x, y) {
      const rect = spriteRegion()?.rect;
      return rect ? { x: (x - rect.x) / rect.width, y: (y - rect.y) / rect.height } : null;
    }

    new MutationObserver(invalidate).observe(document.body, { subtree: true, childList: true, attributes: true,
      attributeFilter: ["hidden", "class", "style", "disabled", "data-companion-open"] });
    const resize = new ResizeObserver(invalidate);
    for (const node of [canvas, modelStage, ...document.querySelectorAll(uiSelector)]) resize.observe(node);
    window.addEventListener("resize", invalidate);
    window.addEventListener("pet-model-hit-mask", invalidate);
    window.addEventListener("mousemove", (event) => {
      const hit = hits(event.clientX, event.clientY, false);
      if (hit !== previousMove) { previousMove = hit; api.refreshPetHitPosition(); }
    });
    window.addEventListener("pointerdown", (event) => {
      if (event.isTrusted && event.button === 0 && hitsUI(event.clientX, event.clientY)) api.setPetUIHeld(true);
    }, true);
    for (const name of ["pointerup", "pointercancel", "blur"]) {
      window.addEventListener(name, () => api.setPetUIHeld(false), true);
    }
    invalidate();

    return { present, hits, hitsCharacter, spritePoint, clear() { current = previous = null; invalidate(); } };
  }

  window.DesktopPetHitRegions = { create };
})();
