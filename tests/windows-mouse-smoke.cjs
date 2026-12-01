const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");
const { createInterface } = require("node:readline");

if (process.platform !== "win32") throw new Error("The native mouse smoke test requires Windows");
const root = path.join(__dirname, "..");

if (!process.versions.electron) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-pet-mouse-"));
  try {
    const env = { ...process.env, PET_MOUSE_SMOKE_DATA: data };
    delete env.ELECTRON_RUN_AS_NODE;
    const result = spawnSync(require("electron"), [__filename, ...process.argv.slice(2)], { env, stdio: "inherit", timeout: 70000 });
    if (result.error) console.error(result.error.message);
    process.exitCode = result.status ?? 1;
  } finally { fs.rmSync(data, { recursive: true, force: true }); }
} else {
  const { app, BrowserWindow, ipcMain, Menu, nativeImage, screen } = require("electron");
  const ignored = new WeakMap();
  let lastScene;
  let lastDrag;
  let uiHeld;
  ipcMain.on("pet-hit-regions", (_event, { sprite, viewport, ui }) => {
    lastScene = { viewport, ui, sprite: sprite && { id: sprite.id, rect: sprite.rect, clip: sprite.clip } };
  });
  ipcMain.on("pet-ui-held", (_event, value) => { uiHeld = value; });
  ipcMain.on("drag-start", () => { lastDrag = "start"; });
  ipcMain.on("drag-end", () => { lastDrag = "end"; });
  const setIgnoreMouseEvents = BrowserWindow.prototype.setIgnoreMouseEvents;
  BrowserWindow.prototype.setIgnoreMouseEvents = function (value, options) {
    ignored.set(this, value);
    return setIgnoreMouseEvents.call(this, value, options);
  };
  const data = process.env.PET_MOUSE_SMOKE_DATA;
  if (!data) throw new Error("The native smoke test requires an isolated profile");
  app.setPath("userData", data);
  fs.writeFileSync(path.join(data, "settings.json"), JSON.stringify({ characterId: "arthur-prototype", persona: { setupDone: true } }));
  require(path.join(root, "src/main.js"));

  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  async function until(check, label, timeout = 5000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      const result = await check();
      if (result) return result;
      await delay(30);
    }
    throw new Error(`Timed out: ${label}`);
  }
  function evaluate(pet, fn, ...args) {
    return pet.webContents.executeJavaScript(`(${fn.toString()})(...${JSON.stringify(args)})`, true);
  }

  function startReceiver(rect) {
    const ps = path.join(process.env.SystemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe");
    const child = spawn(ps, ["-NoProfile", "-File", path.join(__dirname, "windows-mouse-probe.ps1"),
      "-Left", rect.x, "-Top", rect.y, "-Width", rect.width, "-Height", rect.height], { windowsHide: true });
    const replies = new Map();
    const received = [];
    let handle;
    let failure = "";
    let serial = 0;
    child.on("error", (error) => { failure += error.message; });
    child.stderr.on("data", (text) => { failure += text.toString(); });
    child.stdin.on("error", (error) => { failure += error.message; });
    createInterface({ input: child.stdout }).on("line", (line) => {
      const [kind, first, value] = line.trim().split(" ");
      if (kind === "ready") handle = first;
      if (kind === "received") received.push(first);
      if (kind === "reply") replies.set(Number(first), value);
    });
    const alive = () => { if (failure || child.exitCode !== null) throw new Error(`Native test receiver failed: ${failure}`); };
    return {
      ready: () => until(() => { alive(); return handle; }, "WinForms receiver opened", 12000),
      async command(name, ...args) {
        alive();
        const id = ++serial;
        child.stdin.write(`${id} ${name} ${args.join(" ")}\n`);
        const result = await until(() => { alive(); return replies.get(id); }, `Win32 command ${name}`);
        replies.delete(id);
        assert.doesNotMatch(result, /^error:/);
        return result;
      },
      received,
      stop() { if (!child.stdin.destroyed) child.stdin.end(); },
    };
  }

  async function run() {
    await app.whenReady();
    const pet = await until(() => BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().endsWith("/index.html") && win.isVisible()), "desktop pet ready");
    await until(() => evaluate(pet, () => Boolean(hitRegions && spriteImage && character.id === "arthur-prototype")), "sprite and hit mask ready");
    const display = screen.getPrimaryDisplay();
    const { workArea } = display;
    const origin = { x: workArea.x + Math.floor(workArea.width * 0.15), y: workArea.y + 45 };
    pet.setPosition(origin.x, origin.y);
    const bounds = pet.getContentBounds();
    const receiverOrigin = screen.dipToScreenPoint({ x: bounds.x - 16, y: bounds.y - 16 });
    const receiverEnd = screen.dipToScreenPoint({ x: Math.min(workArea.x + workArea.width - 10, bounds.x + bounds.width + 360),
      y: Math.min(workArea.y + workArea.height - 10, bounds.y + bounds.height + 160) });
    const receiver = startReceiver({ ...receiverOrigin, width: receiverEnd.x - receiverOrigin.x, height: receiverEnd.y - receiverOrigin.y });
    const petHandle = pet.getNativeWindowHandle().readBigUInt64LE().toString();
    const oldPopup = Menu.prototype.popup;
    try {
      const behind = await receiver.ready();
      console.log(`Display scale ${display.scaleFactor}, receiver HWND ${behind} physical bounds ${await receiver.command("describe", behind)}, pet HWND ${petHandle} bounds ${await receiver.command("describe", petHandle)}.`);
      const at = async (point, target, label) => {
        pet.moveTop();
        const content = pet.getContentBounds();
        const physical = screen.dipToScreenPoint({ x: content.x + Math.round(point.x), y: content.y + Math.round(point.y) });
        await receiver.command("move", physical.x, physical.y);
        let actual;
        await until(async () => {
          const [x, y] = (await receiver.command("position")).split(",").map(Number);
          if (Math.abs(x - physical.x) > 2 || Math.abs(y - physical.y) > 2) {
            await receiver.command("move", physical.x, physical.y);
            return false;
          }
          actual = await receiver.command("top");
          return actual === target;
        }, `${label}, expected HWND ${target}`)
          .catch(async (error) => {
            const detail = actual ? await receiver.command("describe", actual) : "unknown";
            const state = { nativeBounds: pet.getContentBounds(), cursorDip: screen.getCursorScreenPoint(), lastDrag, uiHeld, lastScene };
            throw new Error(`${error.message}, HWND ${actual} at ${detail}; cursor ${await receiver.command("position")}, target ${JSON.stringify(physical)}, pet ignored=${ignored.get(pet)}\n${JSON.stringify(state)}`);
          });
      };
      const rolePoint = (x, y) => evaluate(pet, (x, y) => {
        const rect = canvas.getBoundingClientRect();
        return { x: rect.left + rect.width * x, y: rect.top + rect.height * y };
      }, x, y);
      const elementCenter = (selector) => evaluate(pet, (selector) => {
        const rect = document.querySelector(selector).getBoundingClientRect();
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      }, selector);
      const clickBehind = async (point, label) => {
        const before = receiver.received.length;
        await at(point, behind, label);
        await receiver.command("left", behind);
        await until(() => receiver.received.length === before + 1 && receiver.received.at(-1) === "Left", `${label} delivered to WinForms`);
        console.log(`PASS ${label}: independent WinForms receiver got the click`);
      };

      await clickBehind({ x: 10, y: 10 }, "transparent window padding");
      await clickBehind(await rolePoint(0.02, 0.25), "transparent pixels inside canvas");
      assert.deepEqual(pet.getContentBounds(), bounds);
      const clicksBeforeSolid = receiver.received.length;
      await at(await rolePoint(0.5, 0.20), petHandle, "opaque head");
      await receiver.command("left", petHandle);
      await until(() => evaluate(pet, () => state === "headPat"), "native click plays head-pat animation");
      assert.equal(receiver.received.length, clicksBeforeSolid);
      console.log("PASS opaque head: Windows hit the pet and activated head pat");

      let menus = 0;
      Menu.prototype.popup = function ({ window }) { assert.equal(window, pet); menus++; };
      await at(await rolePoint(0.5, 0.20), petHandle, "opaque right-click");
      await receiver.command("right", petHandle);
      await until(() => menus === 1, "right-click reaches pet context menu");
      Menu.prototype.popup = oldPopup;
      console.log("PASS right button: native click opens the pet menu path");

      await at(await elementCenter("#talk"), petHandle, "talk button");
      await receiver.command("left", petHandle);
      await until(() => evaluate(pet, () => DesktopPetCompanionInput.isOpen()), "native chat button opens inline composer");
      await at(await elementCenter("#companion-text"), petHandle, "chat text box");
      await receiver.command("left", petHandle);
      await until(() => evaluate(pet, () => document.activeElement.id === "companion-text"), "chat editor focused");
      await at(await elementCenter("#companion-close"), petHandle, "chat close button");
      await receiver.command("left", petHandle);
      await until(() => evaluate(pet, () => !DesktopPetCompanionInput.isOpen()), "chat close hit");
      console.log("PASS chat controls: Windows reaches open, text selection area, and close");

      const beforeDrag = pet.getContentBounds();
      const dragOrigin = await rolePoint(0.5, 0.20);
      await at(dragOrigin, petHandle, "drag starts on solid pixels");
      await receiver.command("down", petHandle);
      await until(() => evaluate(pet, () => Boolean(dragStart && canvas.hasPointerCapture(dragStart.pointerId))), "native pointer captured");
      const distance = Math.min(230, workArea.x + workArea.width - beforeDrag.x - beforeDrag.width - 20);
      assert.ok(distance > beforeDrag.width / 2, "drag moves past the original portrait");
      const target = screen.dipToScreenPoint({ x: beforeDrag.x + Math.round(dragOrigin.x) + distance,
        y: beforeDrag.y + Math.round(dragOrigin.y) + 36 });
      await receiver.command("move", target.x, target.y);
      await until(() => pet.getContentBounds().x >= beforeDrag.x + distance - 4 && evaluate(pet, () => state === "dragging"), "pet follows outside the initial outline");
      await receiver.command("up");
      await until(() => evaluate(pet, () => !dragStart && state === "idle" && !DesktopPetCompanionInput.isOpen()), "native drag ends without phantom click");
      await clickBehind(await rolePoint(0.02, 0.25), "transparent canvas after drag");
      assert.equal(receiver.received.length, clicksBeforeSolid + 1);

      await evaluate(pet, () => window.desktopPet.setSettings({ scale: 1.5 }));
      await until(() => evaluate(pet, () => canvas.getBoundingClientRect().height === 225), "150% layout applied");
      await clickBehind(await rolePoint(0.02, 0.25), "transparent pixels at 150% pet scale");
      await until(() => evaluate(pet, () => state === "idle"), "scaled pet is idle before tapping");
      await at(await rolePoint(0.5, 0.20), petHandle, "opaque pixels at 150% pet scale");
      await receiver.command("left", petHandle);
      await until(() => evaluate(pet, () => state === "headPat"), "scaled opaque pixel receives a native click");

      const fixture = path.join(data, "sequence-fixture");
      fs.mkdirSync(fixture);
      for (const [name, start] of [["left.png", 2], ["right.png", 25]]) {
        const pixels = Buffer.alloc(64 * 64 * 4);
        for (let y = 10; y < 45; y++) for (let x = start; x < start + 10; x++) {
          const offset = (y * 64 + x) * 4;
          pixels.fill(255, offset, offset + 4);
        }
        fs.writeFileSync(path.join(fixture, name), nativeImage.createFromBitmap(pixels, { width: 64, height: 64 }).toPNG());
      }
      fs.writeFileSync(path.join(fixture, "character.json"), JSON.stringify({ name: "Native mouse sequence fixture",
        frame: { width: 64, height: 64 }, animation: { anchor: { x: 0.25, y: 0.8 }, clips: {
          idle: { source: { type: "sequence", files: ["left.png", "right.png"] }, loop: "once", fps: 0.33 },
        } } }));
      const { readPack, installPack } = require(path.join(root, "src/character-import"));
      const pack = readPack(fixture);
      installPack(pack, path.join(data, "characters"));
      await evaluate(pet, (id) => window.desktopPet.setSettings({ characterId: id, scale: 1 }), pack.manifest.id);
      await until(() => evaluate(pet, (id) => character.id === id && ctx.getImageData(20, 46, 1, 1).data[3] === 255,
        pack.manifest.id), "first PNG frame was rendered with its anchor");
      await evaluate(pet, () => animationPlayer.setPaused(true));
      const sequenceBounds = pet.getContentBounds();
      const sequencePoint = await rolePoint(0.71, 0.72);
      assert.equal(await evaluate(pet, ({ x, y }) => hitRegions.hitsCharacter(x, y), sequencePoint), false);
      await clickBehind(sequencePoint, "transparent point on the first anchored PNG frame");
      await evaluate(pet, () => { animationPlayer.setSpeed(4); animationPlayer.setPaused(false); });
      await until(() => evaluate(pet, () => ctx.getImageData(45, 46, 1, 1).data[3] === 255), "the next PNG makes that spot opaque");
      assert.deepEqual(pet.getContentBounds(), sequenceBounds);
      assert.equal(await evaluate(pet, ({ x, y }) => hitRegions.hitsCharacter(x, y), sequencePoint), true);
      await at(sequencePoint, petHandle, "same screen point is interactive on the second anchored PNG frame");
      await receiver.command("left", petHandle);
      await until(() => evaluate(pet, () => state === "headPat"), "second anchored PNG receives a native click");
      console.log("PASS anchored PNG sequence: the same screen point switches from pass-through to pet hit when the frame advances");
      console.log(`Windows native mouse PASS: display scale factor ${display.scaleFactor}, receiver clicks ${receiver.received.length}.`);
    } finally { Menu.prototype.popup = oldPopup; receiver.stop(); }
  }
  run().then(() => app.exit(0), (error) => { console.error(error); app.exit(1); });
}
