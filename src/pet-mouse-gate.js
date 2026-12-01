const { contains, hitMask, validMask, hitsUI } = require("./pet-hit-mask");

function viewportPoint(cursor, bounds, viewport) {
  return { x: (cursor.x - bounds.x) * viewport.width / bounds.width,
    y: (cursor.y - bounds.y) * viewport.height / bounds.height };
}

function validRect(rect) {
  return rect && [rect.x, rect.y, rect.width, rect.height].every((value) => Number.isFinite(value) && Math.abs(value) <= 16384)
    && rect.width > 0 && rect.height > 0;
}

function createMouseGate({ win, cursor, demandModelMask, schedule = setTimeout, cancel = clearTimeout }) {
  const masks = new Map();
  let scene;
  let timer;
  let ignored;
  let visible = false;
  let dragging = false;
  let uiHeld = false;
  let modelDemand = false;

  function apply(ignore) {
    if (ignored === ignore) return;
    win.setIgnoreMouseEvents(ignore, { forward: ignore });
    ignored = ignore;
  }

  function modelDemandChanged(value) {
    if (value === modelDemand) return;
    modelDemand = value;
    demandModelMask(value);
  }

  function refresh() {
    cancel(timer);
    if (!visible || !scene) { apply(true); modelDemandChanged(false); return; }
    if (dragging || uiHeld) { apply(false); return; }

    const point = cursor();
    const bounds = win.getContentBounds();
    const inside = contains(bounds, point.x, point.y);
    const near = contains(bounds, point.x, point.y, 96);
    const { x, y } = viewportPoint(point, bounds, scene.viewport);
    const modelRect = scene.model?.rect;
    modelDemandChanged(inside && Boolean(contains(modelRect, x, y, 12)));
    const hit = inside && (scene.ui.some((rect) => hitsUI(rect, x, y))
      || hitMask(masks.get(scene.sprite?.id), scene.sprite?.rect, scene.sprite?.clip, x, y)
      || hitMask(scene.model?.mask, modelRect, modelRect, x, y));
    apply(!hit);
    timer = schedule(refresh, near ? 12 : 48);
  }

  return {
    update(data) {
      const { viewport, sprite, model, ui } = data || {};
      if (!validRect({ x: 0, y: 0, ...viewport }) || !Array.isArray(ui) || ui.length > 32
        || !ui.every((rect) => validRect(rect) && (rect.radius === undefined || (Number.isFinite(rect.radius) && rect.radius >= 0)))) return;
      const cleanSprite = Number.isSafeInteger(sprite?.id) && sprite.id > 0 && validRect(sprite.rect) && validRect(sprite.clip) ? sprite : null;
      if (cleanSprite && validMask(sprite.mask)) {
        masks.set(sprite.id, sprite.mask);
        if (Number.isSafeInteger(sprite.evict) && sprite.evict !== sprite.id) masks.delete(sprite.evict);
        if (masks.size > 128) masks.delete(masks.keys().next().value);
      }
      scene = { viewport, ui, sprite: cleanSprite, model: validRect(model?.rect)
        ? { rect: model.rect, mask: validMask(model.mask, 192) ? model.mask : null } : null };
      refresh();
    },
    refresh,
    setVisible(value) { visible = value; if (!value) { dragging = false; uiHeld = false; } refresh(); },
    setDragging(value) { dragging = value; refresh(); },
    setUIHeld(value) { uiHeld = value; refresh(); },
    reset() { scene = null; dragging = false; uiHeld = false; masks.clear(); refresh(); },
    dispose() { cancel(timer); },
  };
}

module.exports = { viewportPoint, createMouseGate };
