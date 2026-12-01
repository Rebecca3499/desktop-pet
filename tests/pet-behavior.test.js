const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const behavior = require("../src/pet-behavior");
const manifest = require("../assets/characters/arthur-prototype/character.json");
const { readPack } = require("../src/character-import");
const { loadMain } = require("./helpers");
const { loadPet } = require("./pet-helpers");

function setup(random = [0.5, 0.5]) {
  const shown = [];
  const timers = new Set();
  let allowed = true;
  const config = behavior.normalizeBehavior(manifest.behavior, manifest.states, manifest.frame);
  const controller = behavior.create(config, {
    show: (state) => shown.push(state),
    schedule: (callback, delay) => {
      const timer = { delay, fire() { timers.delete(timer); callback(); } };
      timers.add(timer);
      return timer;
    },
    cancel: (timer) => timers.delete(timer),
    canIdle: () => allowed,
    random: () => random.shift() ?? 0,
  });
  controller.idleAvailabilityChanged();
  return { controller, shown, timers, timer: () => [...timers][0], block: () => { allowed = false; controller.idleAvailabilityChanged(); } };
}

test("standing is quiet until the configured random wait, then sits briefly and reschedules", () => {
  const { shown, timer } = setup();
  assert.deepEqual(shown, ["idle"]);
  assert.equal(timer().delay, 97500);
  timer().fire();
  assert.equal(shown.at(-1), "sitting");
  assert.equal(timer().delay, 8500);
  timer().fire();
  assert.equal(shown.at(-1), "idle");
  assert.equal(timer().delay, 75000);
});

test("head pat cancels sitting, chat interrupts pat, and dragging temporarily overrides chat", () => {
  const { controller, shown, timer } = setup();
  timer().fire();
  const sit = timer();
  controller.pat();
  assert.equal(shown.at(-1), "headPat");
  assert.equal(timer().delay, 720);
  sit.fire();
  assert.equal(shown.at(-1), "headPat");
  const pat = timer();
  controller.setChat("thinking");
  pat.fire();
  controller.pat();
  assert.equal(shown.at(-1), "thinking");
  controller.setDragging(true);
  controller.setChat("speaking");
  assert.equal(shown.at(-1), "dragging");
  controller.setDragging(false);
  assert.equal(shown.at(-1), "speaking");
  controller.setChat("speaking", "happy");
  assert.equal(shown.at(-1), "happy");
  controller.setDragging(true);
  assert.equal(shown.at(-1), "dragging");
  controller.setDragging(false);
  assert.equal(shown.at(-1), "happy");
  assert.equal(timer(), undefined);
  controller.setChat(null);
  assert.equal(shown.at(-1), "idle");
});

test("blocked idle and disposal invalidate already scheduled callbacks", () => {
  const { controller, shown, timer, timers, block } = setup();
  const ambient = timer();
  block();
  ambient.fire();
  assert.equal(timers.size, 0);
  assert.equal(shown.at(-1), "idle");
  controller.pat();
  const pat = timer();
  controller.dispose();
  pat.fire();
  assert.equal(timers.size, 0);
  assert.equal(shown.at(-1), "headPat");
});

test("prototype pack imports with its behavior config and validates animation references", () => {
  const imported = readPack(path.join(__dirname, "../assets/characters/arthur-prototype"));
  assert.deepEqual(imported.manifest.behavior, manifest.behavior);
  const bad = { ...manifest.behavior, idleActions: [{ state: "tea", duration: 5000 }] };
  assert.throws(() => behavior.normalizeBehavior(bad, manifest.states, manifest.frame), /invalid_behavior/);
  const main = loadMain();
  assert.equal(main.run('getCharacterPack("missing").id'), "default");
  main.run('settings.characterId = "arthur-prototype"');
  assert.equal(main.run("displaySize(1).height"), 310);
  assert.equal(main.run("displaySize(2).height"), 460);
});

test("native window stays still inside the prototype click threshold and follows after crossing it", () => {
  let cursor = { x: 100, y: 90 };
  const main = loadMain({ screen: { getCursorScreenPoint: () => cursor } });
  main.run('settings.characterId = "arthur-prototype"; globalThis.positions = []; mainWindow = { getBounds: () => ({ x: 60, y: 50 }), setPosition: (...args) => positions.push(args.slice(0, 2)) }; beginDrag();');
  cursor = { x: 103, y: 94 };
  main.run("moveDrag()");
  assert.equal(main.run("positions.length"), 0);
  cursor = { x: 106, y: 94 };
  main.run("moveDrag()");
  cursor = { x: 100, y: 90 };
  main.run("moveDrag()");
  assert.equal(main.run("JSON.stringify(positions)"), "[[66,54],[60,50]]");
});

async function rendererFixture(api) {
  const pet = loadPet(api);
  let inputOpen = false;
  pet.context.window.DesktopPetCompanionInput = { open: () => { inputOpen = true; }, isOpen: () => inputOpen };
  pet.context.prototype = { ...manifest, spritePath: "prototype.png" };
  pet.run('applyAppState({activeCharacter: prototype, settings: {expressionMode: "automatic"}})');
  pet.images.at(-1).events.load();
  await Promise.resolve();
  assert.equal(pet.run("state"), "idle");
  return { pet, isOpen: () => inputOpen };
}

const pointer = { button: 0, pointerId: 1, clientX: 92, screenX: 100, screenY: 100 };

test("renderer sends head clicks to pat, body clicks to the composer, and ignores outside and other pointers", async () => {
  const { pet, isOpen } = await rendererFixture();
  pet.events.pointerdown({ ...pointer, clientY: -1 });
  pet.events.pointerup(pointer);
  assert.equal(pet.run("state"), "idle");
  pet.events.pointerdown({ ...pointer, clientY: 35 });
  pet.events.pointerup({ ...pointer, pointerId: 2 });
  assert.equal(pet.run("state"), "idle");
  pet.events.pointerup(pointer);
  assert.equal(pet.run("state"), "headPat");
  assert.equal(isOpen(), false);
  pet.events.pointerdown({ ...pointer, clientY: 150 });
  pet.events.pointerup(pointer);
  assert.equal(isOpen(), true);
});

test("pointer move, fast release and cancelled drag each prevent a synthetic body or head click", async () => {
  let nativeMove;
  const { pet, isOpen } = await rendererFixture({ dragMove: () => new Promise((resolve) => { nativeMove = resolve; }) });
  pet.events.pointerdown({ ...pointer, clientY: 151 });
  const pending = [...pet.intervals.values()].at(-1)();
  pet.events.pointermove({ ...pointer, screenX: 108 });
  assert.equal(pet.run("state"), "dragging");
  pet.events.pointerup(pointer);
  nativeMove({ dx: 99, dy: 0 });
  await pending;
  assert.equal(pet.run("state"), "idle");
  assert.equal(isOpen(), false);
  pet.events.pointerdown({ ...pointer, clientY: 35 });
  pet.events.pointerup({ ...pointer, screenX: 115 });
  assert.equal(pet.run("state"), "idle");
  pet.events.pointerdown({ ...pointer, clientY: 151 });
  pet.events.pointermove({ ...pointer, screenX: 109 });
  pet.events.pointercancel(pointer);
  pet.events.pointerup(pointer);
  assert.equal(pet.run("state"), "idle");
  assert.equal(isOpen(), false);
});
