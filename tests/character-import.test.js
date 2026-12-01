const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { zipSync } = require("fflate");
const { readPack, installPack } = require("../src/character-import");
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1sAAAAASUVORK5CYII=", "base64");
test("both bundled character formats can be imported", () => {
  for (const id of ["default", "luna"]) assert.match(readPack(path.join(__dirname, "../assets/characters", id)).manifest.id, /^imported-/);
});
function fixture(t, modify = () => {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pet-import-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const raw = { id: "default", name: "Sample", sprite: "sprite.png", preview: "preview.png", frame: { width: 1, height: 1 }, columns: 1,
    states: { idle: { row: 0, frames: 1, interval: 900 } }, staticExpressions: [{ state: "idle", frame: 0 }] };
  modify(raw);
  fs.writeFileSync(path.join(root, "character.json"), JSON.stringify(raw, null, 2));
  fs.writeFileSync(path.join(root, "sprite.png"), png);
  fs.writeFileSync(path.join(root, "preview.png"), png);
  return { root, raw };
}

test("folder and wrapped ZIP import produce the same isolated character ID", (t) => {
  const { root } = fixture(t);
  const folder = readPack(root);
  assert.match(folder.manifest.id, /^imported-[a-f0-9]{24}$/);
  const archive = zipSync(Object.fromEntries(["character.json", "sprite.png", "preview.png"].map((name) => [`Sample/${name}`, fs.readFileSync(path.join(root, name))])));
  const file = path.join(root, "sample.zip"); fs.writeFileSync(file, archive);
  const zipped = readPack(file);
  assert.deepEqual(zipped.manifest, folder.manifest);
  installPack(folder, path.join(root, "installed"));
  installPack(folder, path.join(root, "installed"));
  assert.equal(fs.readdirSync(path.join(root, "installed")).length, 1);
});

for (const [label, change] of [
  ["path traversal", (raw) => { raw.sprite = "../sprite.png"; }],
  ["invalid row", (raw) => { raw.states.idle.row = 2; }],
  ["invalid frame", (raw) => { raw.staticExpressions[0].frame = 1; }],
  ["missing state", (raw) => { raw.clickActions = ["missing"]; }],
  ["oversized grid", (raw) => { raw.columns = 100; }],
]) test(`import rejects ${label}`, (t) => {
  assert.throws(() => readPack(fixture(t, change).root));
});

test("ZIP path traversal and undecodable PNG never install", (t) => {
  const { root } = fixture(t);
  const file = path.join(root, "bad.zip");
  fs.writeFileSync(file, zipSync({ "../character.json": Buffer.from("{}") }));
  assert.throws(() => readPack(file), /invalid_archive/);
  assert.throws(() => readPack(root, () => false), /image_decode_failed/);
});

test("animation packs import nested sequence and sheet files from folders and ZIPs", (t) => {
  const { root } = fixture(t);
  const manifest = {
    schemaVersion: 2, name: "Animation sample", frame: { width: 1, height: 1 },
    animation: { clips: {
      idle: { source: { type: "sequence", files: ["frames/idle/01.png", "frames/idle/02.png"] } },
      walk: { source: { type: "sheet", file: "sheets/walk.png", columns: 1, row: 0, frames: 1 } },
      sit: { source: { type: "sequence", files: ["frames/sit/01.png"] } },
    } },
  };
  const files = { "character.json": Buffer.from(JSON.stringify(manifest)), "frames/idle/01.png": png,
    "frames/idle/02.png": png, "sheets/walk.png": png, "preview.png": png };
  for (const [name, bytes] of Object.entries(files)) {
    const target = path.join(root, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, bytes);
  }
  const folder = readPack(root);
  const zip = path.join(root, "animated.zip");
  fs.writeFileSync(zip, zipSync(Object.fromEntries(Object.entries(files).map(([name, bytes]) => [`Pack/${name}`, bytes]))));
  assert.deepEqual(readPack(zip).manifest, folder.manifest);
  assert.equal(folder.manifest.sprite, null);
  assert.deepEqual(folder.missing, ["frames/sit/01.png"]);
  const target = path.join(root, "installed");
  installPack(folder, target);
  const installed = path.join(target, folder.manifest.id);
  assert.deepEqual(fs.readFileSync(path.join(installed, "frames/idle/02.png")), png);
  assert.ok(readPack(installed).manifest.animation.clips.walk);

  manifest.frame.width = 2;
  fs.writeFileSync(path.join(root, "character.json"), JSON.stringify(manifest));
  assert.throws(() => readPack(root), /frame_size_mismatch/);
});

test("animation imports reject linked folders and ZIP file aliases", (t) => {
  const { root } = fixture(t);
  const raw = { frame: { width: 1, height: 1 }, animation: { clips: {
    idle: { source: { type: "sequence", files: ["linked/01.png"] } },
  } } };
  const bytes = Buffer.from(JSON.stringify(raw));
  fs.writeFileSync(path.join(root, "character.json"), bytes);
  const other = path.join(root, "other");
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, "01.png"), png);
  fs.symlinkSync(other, path.join(root, "linked"), process.platform === "win32" ? "junction" : "dir");
  assert.throws(() => readPack(root), /invalid_asset_directory/);
  const archive = path.join(root, "aliases.zip");
  fs.writeFileSync(archive, zipSync({ "character.json": bytes, "linked/01.png": png, "linked/01.PNG": png }));
  assert.throws(() => readPack(archive), /invalid_archive/);
});
