const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { unzipSync } = require("fflate");
const { normalizeBehavior } = require("./pet-behavior");
const { safePngPath, normalizeAnimation, animationFiles, animationStates } = require("./animation-config");

const MAX_BYTES = 64 * 1024 * 1024;
function safeName(name) {
  return typeof name === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,100}$/.test(name) && !name.includes("..");
}

function readLimited(file, limit) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > limit) throw new Error("invalid_file");
  return fs.readFileSync(file);
}

function pngSize(bytes) {
  if (!bytes || bytes.length < 33 || Buffer.from(bytes.subarray(0, 8)).toString("hex") !== "89504e470d0a1a0a") throw new Error("invalid_png");
  const buffer = Buffer.from(bytes);
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  if (!width || !height || width > 16384 || height > 16384 || width * height > 80000000) throw new Error("image_too_large");
  return { width, height };
}

function readAsset(root, name, optional) {
  const parts = name.split("/");
  try {
    for (const part of parts.slice(0, -1)) {
      root = path.join(root, part);
      const stat = fs.lstatSync(root);
      if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error("invalid_asset_directory");
    }
    return readLimited(path.join(root, parts.at(-1)), MAX_BYTES);
  } catch (error) {
    if (!optional || error.code !== "ENOENT") throw error;
    return null;
  }
}

function readArchive(source) {
  let total = 0;
  const entries = new Set();
  const zip = unzipSync(readLimited(source, MAX_BYTES), { filter(entry) {
    const key = entry.name.toLowerCase().replace(/\/$/, "");
    if (entries.size >= 768 || entries.has(key) || /(?:^|\/)(?:\.{1,2})(?:\/|$)|\\|^\/|:/.test(entry.name)) throw new Error("invalid_archive");
    entries.add(key);
    if (!Number.isSafeInteger(entry.originalSize) || entry.originalSize < 0) throw new Error("invalid_size");
    total += entry.originalSize;
    if (total > MAX_BYTES) throw new Error("archive_too_large");
    return /(^|\/)character\.json$|\.png$/.test(entry.name);
  } });
  const manifests = Object.keys(zip).filter((name) => /(^|\/)character\.json$/.test(name));
  if (manifests.length !== 1) throw new Error("manifest_count");
  const root = manifests[0].slice(0, -"character.json".length);
  return Object.fromEntries(Object.entries(zip).filter(([name]) => name.startsWith(root))
    .map(([name, bytes]) => [name.slice(root.length), Buffer.from(bytes)]));
}

function readPack(source, decodeImage) {
  const stat = fs.lstatSync(source);
  if (stat.isSymbolicLink()) throw new Error("symlink");
  const archive = stat.isDirectory() ? null : readArchive(source);
  const manifestBytes = archive ? archive["character.json"] : readLimited(path.join(source, "character.json"), 262144);
  if (manifestBytes.length > 262144) throw new Error("manifest_too_large");
  const raw = JSON.parse(manifestBytes.toString("utf8"));
  const frame = raw.frame || {};
  const animation = normalizeAnimation(raw.animation, frame);
  const sprite = raw.sprite || (animation && !Object.keys(raw.states || {}).length ? null : "sprite.png");
  const preview = raw.preview || "preview.png";
  if (![sprite, preview].filter((name) => name !== null).every((name) => animation ? safePngPath(name) : safeName(name) && name.endsWith(".png"))) {
    throw new Error("invalid_name");
  }
  const expected = [...new Set([sprite, preview, ...(animation ? animationFiles(animation) : [])].filter(Boolean))];
  if (new Set(expected.map((name) => name.toLowerCase())).size !== expected.length) throw new Error("invalid_animation_files");
  const files = Object.create(null);
  const sizes = new Map();
  let totalBytes = 0;
  let totalPixels = 0;
  for (const name of expected) {
    const bytes = archive ? archive[name] : readAsset(source, name, Boolean(animation));
    if (!bytes && animation) continue;
    if (!bytes) throw new Error("missing_image");
    const size = pngSize(bytes);
    const pixels = size.width * size.height;
    totalBytes += bytes.length;
    totalPixels += pixels;
    if (totalBytes > MAX_BYTES || (animation && totalPixels > 96000000)) throw new Error("pack_too_large");
    if (name === preview && pixels > 4000000) throw new Error("preview_too_large");
    if (decodeImage && !decodeImage(bytes)) throw new Error("image_decode_failed");
    files[name] = bytes;
    sizes.set(name, size);
  }
  const size = sizes.get(sprite);
  const states = raw.states || {};
  if ((!animation && !Object.hasOwn(states, "idle")) || typeof states !== "object" || Array.isArray(states)
    || Object.keys(states).length > 128) throw new Error("invalid_states");
  if (sprite && ![frame.width, frame.height, raw.columns].every((n) => Number.isInteger(n) && n > 0)) throw new Error("invalid_grid");
  if (size && (size.width !== frame.width * raw.columns || size.height % frame.height)) throw new Error("grid_mismatch");
  for (const [name, state] of Object.entries(states)) {
    if (!safeName(name) || !state || !Number.isInteger(state.row) || state.row < 0 || (size && state.row >= size.height / frame.height)
      || !Number.isInteger(state.frames) || state.frames < 1 || state.frames > raw.columns
      || !Number.isFinite(state.interval) || state.interval < 16 || state.interval > 60000) throw new Error("invalid_state");
  }
  if (animation) {
    for (const { source } of Object.values(animation.clips)) {
      if (source.type === "sequence") {
        for (const file of source.files) {
          const size = sizes.get(file);
          if (size && (size.width !== frame.width || size.height !== frame.height)) throw new Error("frame_size_mismatch");
        }
      } else {
        const size = sizes.get(source.file);
        if (size && (size.width !== frame.width * source.columns || size.height % frame.height
          || source.row >= size.height / frame.height)) throw new Error("grid_mismatch");
      }
    }
  }
  const available = animation ? animationStates(animation, states) : states;
  for (const key of ["automaticActions", "clickActions"]) {
    if (raw[key] !== undefined && (!Array.isArray(raw[key]) || raw[key].length > 256
      || raw[key].some((name) => !Object.hasOwn(available, name)))) throw new Error("invalid_action");
  }
  if (raw.staticExpressions !== undefined && (!Array.isArray(raw.staticExpressions) || raw.staticExpressions.length > 512
    || raw.staticExpressions.some((item) => !item || !Object.hasOwn(available, item.state)
      || !Number.isInteger(item.frame) || item.frame < 0 || item.frame >= available[item.state].frames))) throw new Error("invalid_expression");
  const behavior = normalizeBehavior(raw.behavior, available, frame);
  const hash = createHash("sha256").update(JSON.stringify(raw));
  if (animation) {
    for (const name of Object.keys(files).sort()) hash.update(JSON.stringify([name, files[name].length])).update(files[name]);
  } else hash.update(files[sprite]).update(files[preview]);
  const digest = hash.digest("hex").slice(0, 24);
  const manifest = {
    schemaVersion: animation ? 2 : 1, id: `imported-${digest}`, name: String(raw.name || "Character").slice(0, 80),
    description: String(raw.description || "").slice(0, 500), sprite, preview, frame,
    columns: raw.columns, states, automaticActions: raw.automaticActions || [],
    clickActions: raw.clickActions || [], staticExpressions: raw.staticExpressions || [],
    ...(behavior && { behavior }),
    ...(animation && { animation }),
  };
  return { manifest, files, missing: expected.filter((name) => !sizes.has(name)) };
}

function installPack(pack, root) {
  const target = path.join(root, pack.manifest.id);
  if (fs.existsSync(target)) return;
  fs.mkdirSync(root, { recursive: true });
  const staging = fs.mkdtempSync(path.join(root, ".import-"));
  try {
    for (const [name, bytes] of Object.entries(pack.files)) {
      const file = path.join(staging, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, bytes);
    }
    fs.writeFileSync(path.join(staging, "character.json"), JSON.stringify(pack.manifest, null, 2));
    fs.renameSync(staging, target);
  } finally { fs.rmSync(staging, { recursive: true, force: true }); }
}

module.exports = { readPack, installPack, pngSize };
