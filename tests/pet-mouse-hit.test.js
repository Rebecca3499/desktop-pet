const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const masks = require("../src/pet-hit-mask");
const { createMouseGate, viewportPoint } = require("../src/pet-mouse-gate");

function mask(width, height, alpha) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  alpha.forEach((value, index) => { rgba[index * 4 + 3] = value; });
  return masks.packAlpha(rgba, width, height);
}

test("alpha holes pass and nonzero silhouette pixels follow scaled and clipped anchor placement", () => {
  const bitmap = mask(3, 2, [0, 255, 0, 200, 8, 128]);
  const destination = { x: -10, y: 20, width: 90, height: 40 };
  const clip = { x: 0, y: 0, width: 70, height: 80 };
  assert.equal(masks.hitMask(bitmap, destination, clip, 40, 29), true);
  assert.equal(masks.hitMask(bitmap, destination, clip, 40, 50), false);
  assert.equal(masks.hitMask(bitmap, destination, clip, 12, 50), true);
  assert.equal(masks.hitMask(bitmap, destination, clip, -5, 50), false);
  assert.equal(masks.hitMask(bitmap, destination, clip, 70, 51), false);
  assert.equal(masks.hitsUI({ x: 5, y: 6, width: 25, height: 25, radius: 6 }, 5, 6), false);
  assert.equal(masks.hitsUI({ x: 5, y: 6, width: 25, height: 25, radius: 6 }, 15, 6), true);
});

test("DIP coordinates with a negative display origin map to the renderer viewport without a DPI multiplier", () => {
  const bounds = { x: -900, y: 120, width: 360, height: 480 };
  assert.deepEqual(viewportPoint({ x: -810, y: 240 }, bounds, { width: 360, height: 480 }), { x: 90, y: 120 });
  assert.deepEqual(viewportPoint({ x: -810, y: 240 }, bounds, { width: 240, height: 320 }), { x: 60, y: 80 });
});

function fixture() {
  const changes = [], demands = [];
  let cursor = { x: 1001, y: 1001 };
  const gate = createMouseGate({ win: { setIgnoreMouseEvents: (ignore, options) => changes.push([ignore, options.forward]),
    getContentBounds: () => ({ x: 100, y: 200, width: 300, height: 280 }) },
  cursor: () => cursor, demandModelMask: (active) => demands.push(active), schedule: () => 1, cancel() {} });
  gate.setVisible(true);
  return { gate, changes, demands, point(x, y) { cursor = { x: 100 + x, y: 200 + y }; gate.refresh(); },
    isIgnored: () => changes.at(-1)[0] };
}

test("native gate defaults to pass-through and responds to current frame, layout and UI while the mouse is stationary", () => {
  const { gate, changes, point, isIgnored } = fixture();
  const rect = { x: 40, y: 80, width: 100, height: 100 };
  const scene = { viewport: { width: 300, height: 280 }, ui: [], sprite: { id: 1, rect, clip: rect, mask: mask(2, 1, [0, 255]) } };
  assert.deepEqual(changes, [[true, true]]);
  gate.update(scene);
  point(50, 100);
  assert.ok(isIgnored());
  gate.update({ ...scene, sprite: { ...scene.sprite, id: 2, mask: mask(2, 1, [255, 0]) } });
  assert.equal(isIgnored(), false);
  gate.update({ ...scene, sprite: { id: 1, rect, clip: rect } });
  assert.ok(isIgnored(), "a cached first frame can be selected without resending its mask");
  gate.update({ ...scene, ui: [{ x: 48, y: 99, width: 10, height: 10 }] });
  assert.equal(isIgnored(), false);
  const previous = changes.length;
  gate.refresh(); gate.refresh();
  assert.equal(changes.length, previous, "unchanged hit state does not toggle the native window again");
  gate.reset();
  assert.ok(isIgnored());
});

test("press capture bypasses mask results until release, and Live2D samples only near its stage", () => {
  const { gate, point, isIgnored, demands } = fixture();
  const rect = { x: 20, y: 60, width: 100, height: 100 };
  const scene = { viewport: { width: 300, height: 280 }, ui: [], model: { rect } };
  gate.update(scene);
  point(60, 75);
  assert.deepEqual(demands, [true]);
  assert.ok(isIgnored(), "the Live2D stage is transparent while no silhouette is ready");
  gate.update({ ...scene, model: { rect, mask: mask(1, 1, [255]) } });
  assert.equal(isIgnored(), false);
  gate.setDragging(true);
  point(210, 40);
  assert.equal(isIgnored(), false);
  gate.setDragging(false);
  assert.ok(isIgnored());
  assert.deepEqual(demands, [true, false]);
  gate.setUIHeld(true);
  assert.equal(isIgnored(), false);
  gate.setVisible(false);
  assert.ok(isIgnored());
});

test("renderer extracts each source frame once and sends reusable masks with the actual draw transform", () => {
  const scenes = [], queued = [];
  let reads = 0;
  const rect = (left, top, width, height) => ({ getBoundingClientRect: () => ({ left, top, width, height }) });
  const canvas = { width: 200, height: 200, ...rect(10, 30, 100, 100) };
  const scratch = { getContext: () => ({ drawImage() {}, getImageData() { reads++; return { data: new Uint8Array(400) }; } }) };
  const context = vm.createContext({ innerWidth: 300, innerHeight: 280,
    document: { body: {}, querySelector: () => rect(0, 0, 0, 0), querySelectorAll: () => [], createElement: () => scratch },
    queueMicrotask: (fn) => queued.push(fn), window: { DesktopPetHitMask: masks, addEventListener() {} },
    MutationObserver: class { observe() {} }, ResizeObserver: class { observe() {} },
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../src/pet-hit-regions.js"), "utf8"), context);
  const controller = context.window.DesktopPetHitRegions.create(canvas, { updatePetHitRegions: (scene) => scenes.push(scene) }, () => null);
  const image = {};
  const draw = (cell) => { controller.present(image, cell, 0, 10, 10, -10, 20, 200, 180); queued.shift()(); };
  draw(0); draw(10); draw(0);
  assert.equal(reads, 2);
  assert.equal(scenes[0].sprite.rect.x, 5);
  assert.equal(scenes[0].sprite.rect.y, 40);
  assert.equal(scenes[0].sprite.rect.height, 90);
  const point = controller.spritePoint(30, 58);
  assert.equal(point.x, 0.25);
  assert.equal(point.y, 0.2);
  assert.ok(scenes[0].sprite.mask);
  assert.equal(scenes[2].sprite.id, scenes[0].sprite.id);
  assert.equal(scenes[2].sprite.mask, undefined);
});
