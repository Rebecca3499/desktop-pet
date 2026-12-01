(() => {
  const DEFAULT_ANCHOR = { x: 0.5, y: 1 };
  const aliases = new Map(Object.entries({
    walk: ["running", "runningRight"], sit: ["sitting"], sleep: ["sit", "sitting"],
    happy: ["jumping", "waving", "speaking"], angry: ["failed", "speaking"], shy: ["headPat", "review", "speaking"],
    dragged: ["dragging", "running"], headPat: ["shy", "waving"],
    thinking: ["review"], speaking: ["waving"],
    sitting: ["sit"], dragging: ["dragged"], running: ["walk"],
  }));
  const placeholderRows = new Map(Object.entries({ idle: [0, 1], sit: [1, 1], sitting: [1, 1], sleep: [1, 1],
    headPat: [2, 3], happy: [2, 3], shy: [2, 3], dragged: [3, 2], dragging: [3, 2],
    thinking: [4, 3], speaking: [5, 3], walk: [6, 3] }));

  function sheetFrames(url, frame, row, start, count) {
    return Array.from({ length: count }, (_, index) => ({ url, x: (start + index) * frame.width, y: row * frame.height, ...frame }));
  }

  function catalog(pack) {
    const clips = new Map();
    const legacy = new Map();
    for (const [name, clip] of Object.entries(pack.animation?.clips || {})) {
      const { source } = clip;
      const urls = pack.animation.urls;
      const frames = source.type === "sequence"
        ? source.files.map((file) => ({ url: urls[file], x: 0, y: 0, ...pack.frame, exact: true }))
        : sheetFrames(urls[source.file], pack.frame, source.row, source.start, source.frames);
      clips.set(name, { ...clip, name, frames, interval: 1000 / clip.fps, kind: source.type });
    }
    for (const [name, clip] of Object.entries(pack.legacyStates || pack.states || {})) {
      if (!pack.spritePath || !Number.isInteger(clip.row) || !Number.isInteger(clip.frames) || clip.frames < 1) continue;
      legacy.set(name, { name, kind: "legacy", anchor: pack.animation?.anchor || DEFAULT_ANCHOR,
        loop: "repeat", playCount: null, interval: clip.interval,
        frames: sheetFrames(pack.spritePath, pack.frame, clip.row, 0, clip.frames) });
    }
    return { clips, legacy };
  }

  function candidateClips({ clips, legacy }, requested) {
    const candidates = [];
    for (const name of new Set([requested, ...(aliases.get(requested) || []), "idle"])) {
      if (clips.has(name)) candidates.push(clips.get(name));
      if (legacy.has(name)) candidates.push(legacy.get(name));
    }
    const [row, count] = placeholderRows.get(requested) || placeholderRows.get("idle");
    candidates.push({ name: requested, kind: "placeholder", anchor: DEFAULT_ANCHOR, loop: "repeat", playCount: null,
      interval: 240, frames: sheetFrames("../assets/characters/arthur-prototype/sprite.png", { width: 128, height: 150 }, row, 0, count) });
    return candidates;
  }

  function timeline(clip, step) {
    const count = clip.frames.length;
    const pingPong = clip.loop === "ping-pong" && count > 1;
    const cycle = pingPong ? count * 2 - 2 : count;
    const finished = clip.playCount !== null && step >= clip.playCount * cycle;
    if (finished) return { index: pingPong ? 0 : count - 1, finished };
    const index = step % cycle;
    return { index: pingPong && index >= count ? cycle - index : index, finished };
  }

  function drawFrame(canvas, ctx, image, frame, anchor) {
    const scale = Math.min(canvas.width / frame.width, canvas.height / frame.height);
    const width = frame.width * scale;
    const height = frame.height * scale;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    const region = [frame.x, frame.y, frame.width, frame.height,
      canvas.width * DEFAULT_ANCHOR.x - width * anchor.x, canvas.height - height * anchor.y, width, height];
    ctx.drawImage(image, ...region);
    return region;
  }

  function loadImage(url) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.addEventListener("load", () => resolve(image), { once: true });
      image.addEventListener("error", reject, { once: true });
      image.src = url;
    });
  }

  function createPlayer(pack, { canvas, load = loadImage, schedule = setTimeout, cancel = clearTimeout, onFrame = () => {}, onDraw }) {
    const ctx = canvas.getContext("2d", { alpha: true });
    const sources = catalog(pack);
    const cache = new Map();
    let selected;
    let frames;
    let state;
    let step = 0;
    let ticket = 0;
    let timer;
    let speed = 1;
    let paused = false;
    let fallback = false;

    async function prepare(frame) {
      if (!frame.url) throw new Error("missing_animation_image");
      if (!cache.has(frame.url)) cache.set(frame.url, load(frame.url));
      const image = await cache.get(frame.url);
      if (image.naturalWidth < frame.x + frame.width || image.naturalHeight < frame.y + frame.height
        || (frame.exact && (image.naturalWidth !== frame.width || image.naturalHeight !== frame.height))) {
        throw new Error("invalid_animation_image");
      }
      return image;
    }

    function refresh() {
      cancel(timer);
      if (!selected) return;
      const { index, finished } = timeline(selected, step);
      const region = drawFrame(canvas, ctx, frames[index], selected.frames[index], selected.anchor);
      onDraw?.(frames[index], ...region);
      onFrame({ requested: state, resolved: selected.name, kind: selected.kind, index, length: frames.length,
        loop: selected.loop, anchor: selected.anchor, finished, fallback });
      if (paused || finished || (frames.length === 1 && selected.playCount === null)) return;
      const active = ticket;
      timer = schedule(() => { if (active === ticket) { ++step; refresh(); } }, selected.interval / speed);
    }

    async function play(requested) {
      const active = ++ticket;
      cancel(timer);
      selected = null;
      state = requested;
      for (const [index, clip] of candidateClips(sources, requested).entries()) {
        let loaded;
        try { loaded = await Promise.all(clip.frames.map(prepare)); }
        catch { if (ticket !== active) return; continue; }
        if (ticket !== active) return;
        frames = loaded;
        selected = clip;
        fallback = index > 0 || requested !== clip.name || clip.kind === "placeholder";
        step = 0;
        refresh();
        return;
      }
      onFrame({ requested, kind: "unavailable" });
    }

    return {
      play,
      setSpeed(value) { if (Number.isFinite(value) && value >= 0.25 && value <= 4) { speed = value; refresh(); } },
      setPaused(value) { paused = value; refresh(); },
      dispose() { ++ticket; cancel(timer); selected = null; frames = null; cache.clear(); },
    };
  }

  const api = { createPlayer, candidateClips, catalog, timeline, drawFrame };
  if (typeof module !== "undefined") module.exports = api;
  else window.DesktopPetAnimation = api;
})();
