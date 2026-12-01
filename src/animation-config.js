"use strict";

const BASE_ANCHOR = { x: 0.5, y: 1 };
const STATE_NAMES = ["idle", "walk", "sit", "sleep", "happy", "angry", "shy", "dragged", "headPat", "thinking", "speaking"];
const LOOPS = ["repeat", "once", "ping-pong"];
const inRange = (value, low, high) => Number.isInteger(value) && value >= low && value <= high;
const validState = (name) => typeof name === "string" && /^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(name);

function safePngPath(name) {
  if (typeof name !== "string" || name.length > 220 || !name.endsWith(".png")) return false;
  return name.split("/").every((part) => /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,79}$/.test(part)
    && !part.includes("..") && !part.endsWith(".") && !/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(part));
}

function anchor(value, defaultValue) {
  if (value === undefined) return { ...defaultValue };
  if (!value || ![value.x, value.y].every((point) => Number.isFinite(point) && point >= 0 && point <= 1)) {
    throw new Error("invalid_animation_anchor");
  }
  return { x: value.x, y: value.y };
}

function normalizeSource(source) {
  if (source?.type === "sequence" && Array.isArray(source.files) && source.files.length >= 1
    && source.files.length <= 240 && Array.from(source.files).every(safePngPath)) {
    return { type: "sequence", files: [...source.files] };
  }
  const start = source?.start ?? 0;
  if (source?.type === "sheet" && safePngPath(source.file) && inRange(source.columns, 1, 240)
    && inRange(source.row, 0, 239) && inRange(start, 0, source.columns - 1)
    && inRange(source.frames, 1, source.columns - start)) {
    return { type: "sheet", file: source.file, columns: source.columns, row: source.row, start, frames: source.frames };
  }
  throw new Error("invalid_animation_source");
}

function normalizeAnimation(raw, frame) {
  if (raw === undefined) return null;
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || !raw.clips || typeof raw.clips !== "object" || Array.isArray(raw.clips)
    || Object.keys(raw.clips).length > 128 || ![frame?.width, frame?.height].every((size) => inRange(size, 1, 4096))) {
    throw new Error("invalid_animation");
  }
  const rootAnchor = anchor(raw.anchor, BASE_ANCHOR);
  const clips = Object.fromEntries(Object.entries(raw.clips).map(([name, clip]) => {
    if (!validState(name) || !clip || typeof clip !== "object" || Array.isArray(clip)) throw new Error("invalid_animation_clip");
    const { fps = 8, loop = "repeat", playCount = loop === "once" ? 1 : null } = clip;
    if (!Number.isFinite(fps) || fps < 0.1 || fps > 60 || !LOOPS.includes(loop)
      || (loop === "once" ? playCount !== 1 : playCount !== null && !inRange(playCount, 1, 1000))) {
      throw new Error("invalid_animation_playback");
    }
    return [name, { source: normalizeSource(clip.source), fps, loop, playCount, anchor: anchor(clip.anchor, rootAnchor) }];
  }));
  const files = animationFiles({ clips });
  if (files.length > 512 || new Set(files.map((file) => file.toLowerCase())).size !== files.length) {
    throw new Error("invalid_animation_files");
  }
  return { anchor: rootAnchor, clips };
}

function animationFiles(animation) {
  return [...new Set(Object.values(animation.clips).flatMap(({ source }) => source.type === "sequence" ? source.files : [source.file]))].sort();
}

function animationStates(animation, legacy) {
  return Object.fromEntries([...new Set([...STATE_NAMES, ...Object.keys(legacy), ...Object.keys(animation.clips)])].map((name) => {
    const clip = Object.hasOwn(animation.clips, name) && animation.clips[name];
    const frames = clip ? clip.source.frames ?? clip.source.files.length : legacy[name]?.frames ?? 1;
    return [name, { frames }];
  }));
}

module.exports = { safePngPath, normalizeAnimation, animationFiles, animationStates };
