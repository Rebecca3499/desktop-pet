const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeAnimation, animationStates } = require("../src/animation-config");
const { createPlayer, timeline } = require("../src/animation-player");

const frame = { width: 32, height: 40 };
const sequence = (...files) => ({ type: "sequence", files });
const image = (url, width = 32, height = 40) => ({ url, naturalWidth: width, naturalHeight: height });

function pack(clips, options = {}) {
  const normalized = normalizeAnimation({ clips, anchor: options.anchor }, frame);
  return { frame, animation: { ...normalized, urls: options.urls || {} },
    legacyStates: options.legacyStates, spritePath: options.spritePath };
}

function setup(character, load) {
  const log = [];
  const draws = [];
  const timers = new Set();
  const player = createPlayer(character, { load,
    canvas: { ...frame, getContext: () => ({ clearRect() {}, drawImage: (...args) => draws.push(args) }) },
    onFrame: (value) => log.push(value),
    schedule(fn, delay) { const timer = { delay, tick() { timers.delete(timer); fn(); } }; timers.add(timer); return timer; },
    cancel: (timer) => timers.delete(timer),
  });
  return { player, log, draws, timers, tick: () => [...timers][0].tick() };
}

test("animation config checks file paths, FPS, loop counts and normalized anchors", () => {
  const config = normalizeAnimation({ anchor: { x: 0.2, y: 0.8 }, clips: {
    walk: { source: sequence("frames/walk/001.png"), fps: 12, loop: "once" },
  } }, frame);
  assert.deepEqual(config.clips.walk.anchor, { x: 0.2, y: 0.8 });
  assert.equal(config.clips.walk.playCount, 1);
  assert.ok(["idle", "walk", "sit", "sleep", "happy", "angry", "shy", "dragged"].every((name) => Object.hasOwn(animationStates(config, {}), name)));
  for (const source of [sequence("../x.png"), sequence("C:/x.png"), sequence("frames/NUL.png"), sequence("./x.png"), sequence("https://host/x.png"), sequence("a.png", "A.png"),
    { type: "sheet", file: "a.png", columns: 3, row: 0, start: 2, frames: 2 }]) {
    assert.throws(() => normalizeAnimation({ clips: { idle: { source } } }, frame), /invalid_animation/);
  }
  for (const invalid of [{ fps: 0 }, { loop: "once", playCount: 3 }, { loop: "random" }, { anchor: { x: 2, y: 1 } }]) {
    assert.throws(() => normalizeAnimation({ clips: { idle: { source: sequence("a.png"), ...invalid } } }, frame), /invalid_animation/);
  }
});

test("repeat, one-shot and ping-pong honor finite and infinite cycle counts", () => {
  const clip = (loop, playCount) => ({ frames: [0, 1, 2], loop, playCount });
  const indices = (loop, count, length) => Array.from({ length }, (_, step) => timeline(clip(loop, count), step).index);
  assert.deepEqual(indices("repeat", null, 7), [0, 1, 2, 0, 1, 2, 0]);
  assert.deepEqual(indices("repeat", 2, 7), [0, 1, 2, 0, 1, 2, 2]);
  assert.equal(timeline(clip("once", 1), 3).finished, true);
  assert.deepEqual(indices("ping-pong", 2, 9), [0, 1, 2, 1, 0, 1, 2, 1, 0]);
  assert.equal(timeline(clip("ping-pong", 2), 8).finished, true);
});

test("sequence uses configured order, speed, pausing and per-clip anchor", async () => {
  const character = pack({ idle: { source: sequence("two.png", "one.png"), fps: 10, loop: "once", anchor: { x: 0.25, y: 0.75 } } },
    { urls: { "one.png": "one", "two.png": "two" } });
  const { player, log, draws, timers, tick } = setup(character, async (url) => image(url));
  await player.play("idle");
  assert.equal(draws[0][0].url, "two");
  assert.deepEqual(draws[0].slice(5), [8, 10, 32, 40]);
  player.setSpeed(2);
  assert.equal([...timers][0].delay, 50);
  player.setPaused(true);
  assert.equal(timers.size, 0);
  player.setPaused(false);
  tick();
  assert.equal(draws.at(-1)[0].url, "one");
  tick();
  assert.equal(log.at(-1).finished, true);
  assert.equal(log.at(-1).index, 1);
  assert.equal(timers.size, 0);
});

test("sprite sheet crops row and starting cell and reuses its loaded image", async () => {
  const character = pack({ walk: { source: { type: "sheet", file: "sheet.png", columns: 4, row: 1, start: 1, frames: 3 } } },
    { urls: { "sheet.png": "sheet" } });
  let reads = 0;
  const { player, draws, tick } = setup(character, async (url) => { reads++; return image(url, 128, 80); });
  await player.play("walk");
  assert.deepEqual(draws.at(-1).slice(1, 5), [32, 40, 32, 40]);
  tick();
  assert.deepEqual(draws.at(-1).slice(1, 5), [64, 40, 32, 40]);
  await player.play("walk");
  assert.equal(reads, 1);
  player.dispose();
});

test("missing or dimension-mismatched clips fall back to legacy or bundled placeholder", async () => {
  const { player, log } = setup(pack({ idle: { source: sequence("broken.png") } },
    { urls: { "broken.png": "broken" }, legacyStates: { idle: { row: 0, frames: 1, interval: 1000 } }, spritePath: "legacy" }),
    async (url) => image(url, 33, 40));
  await player.play("sleep");
  assert.equal(log.at(-1).kind, "legacy");
  assert.equal(log.at(-1).resolved, "idle");
  assert.equal(log.at(-1).fallback, true);
  const missing = setup(pack({ happy: { source: sequence("missing.png") } }), async (url) => image(url, 384, 1050));
  await missing.player.play("happy");
  assert.equal(missing.log.at(-1).kind, "placeholder");
  assert.equal(missing.log.at(-1).index, 0);
  missing.player.dispose();
});

test("an interrupted load and previous timer cannot overwrite a newer state", async () => {
  let finishIdle;
  const { player, log, draws, timers } = setup(pack({ idle: { source: sequence("idle.png") }, dragged: { source: sequence("drag-a.png", "drag-b.png") } },
    { urls: { "idle.png": "idle", "drag-a.png": "drag-a", "drag-b.png": "drag-b" } }), (url) => url === "idle"
    ? new Promise((resolve) => { finishIdle = resolve; }) : Promise.resolve(image(url)));
  const pending = player.play("idle");
  await player.play("dragged");
  finishIdle(image("idle"));
  await pending;
  const dragTimer = [...timers][0];
  dragTimer.tick();
  assert.equal(draws.at(-1)[0].url, "drag-b");
  await player.play("idle");
  dragTimer.tick();
  assert.equal(log.at(-1).requested, "idle");
  assert.equal(timers.size, 0);
  player.dispose();
});
