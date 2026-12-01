(() => {
  const fields = Object.fromEntries(["title", "reload", "character-label", "state-label", "speed-label", "character", "state",
    "speed", "rate", "preview", "pause", "replay", "status", "frame-info"].map((id) => [id, document.getElementById(id)]));
  const translations = {
    "zh-CN": { title: "动画预览", reload: "重新载入素材", character: "角色", state: "状态", speed: "速度", pause: "暂停", resume: "继续",
      replay: "重播", loading: "正在载入…", unavailable: "无可用素材", fallback: "回退", finished: "已播完", frame: "帧", anchor: "锚点",
      sequence: "PNG 序列", sheet: "Sprite Sheet", legacy: "旧版精灵图", placeholder: "占位图" },
    "ja-JP": { title: "アニメーションプレビュー", reload: "素材を再読み込み", character: "キャラクター", state: "状態", speed: "速度",
      pause: "一時停止", resume: "再開", replay: "再生し直す", loading: "読み込み中…", unavailable: "素材がありません", fallback: "代替",
      finished: "再生終了", frame: "フレーム", anchor: "アンカー", sequence: "PNG シーケンス", sheet: "スプライトシート",
      legacy: "旧スプライトシート", placeholder: "プレースホルダー" },
    "en-US": { title: "Animation Preview", reload: "Reload assets", character: "Character", state: "State", speed: "Speed", pause: "Pause", resume: "Resume",
      replay: "Replay", loading: "Loading…", unavailable: "No usable animation asset", fallback: "Fallback", finished: "Finished", frame: "Frame",
      anchor: "Anchor", sequence: "PNG sequence", sheet: "Sprite sheet", legacy: "Legacy sprite sheet", placeholder: "Placeholder" },
  };
  let labels = translations["en-US"];
  let player;
  let paused = false;

  function updateFrame(info) {
    if (info.kind === "unavailable") {
      fields.status.textContent = labels.unavailable;
      return;
    }
    const message = [info.fallback ? `${labels.fallback} ${info.requested} → ${info.resolved}` : info.resolved,
      labels[info.kind], info.finished ? labels.finished : ""].filter(Boolean).join(" · ");
    if (fields.status.textContent !== message) fields.status.textContent = message;
    fields.status.dataset.kind = info.kind;
    fields["frame-info"].textContent = `${labels.frame} ${info.index + 1}/${info.length} · ${info.loop} · ${labels.anchor} (${info.anchor.x}, ${info.anchor.y})`;
  }

  function play() {
    paused = false;
    fields.pause.textContent = labels.pause;
    fields.status.textContent = labels.loading;
    delete fields.status.dataset.kind;
    fields["frame-info"].textContent = "";
    player.play(fields.state.value);
    player.setPaused(false);
  }

  function selectPack(pack) {
    player?.dispose();
    fields.state.replaceChildren(...Object.keys(pack.states).map((state) => new Option(state, state)));
    fields.state.value = "idle";
    player = window.DesktopPetAnimation.createPlayer(pack, { canvas: fields.preview, onFrame: updateFrame });
    player.setSpeed(Number(fields.speed.value));
    play();
  }

  fields.reload.addEventListener("click", () => window.location.reload());
  fields.state.addEventListener("change", play);
  fields.replay.addEventListener("click", play);
  fields.pause.addEventListener("click", () => {
    paused = !paused;
    fields.pause.textContent = paused ? labels.resume : labels.pause;
    player.setPaused(paused);
  });
  fields.speed.addEventListener("input", () => {
    fields.rate.value = `${Number(fields.speed.value)}×`;
    player?.setSpeed(Number(fields.speed.value));
  });
  fields.pause.disabled = fields.replay.disabled = fields.state.disabled = true;

  window.desktopPetAnimationPreview.getCatalog().then(({ packs, characterId, language }) => {
    if (!packs.length) throw new Error("No sprite character");
    labels = translations[language] || labels;
    document.documentElement.lang = language;
    document.title = labels.title;
    fields.preview.setAttribute("aria-label", labels.title);
    for (const key of ["title", "reload", "pause", "replay"]) fields[key].textContent = labels[key];
    for (const key of ["character", "state", "speed"]) fields[`${key}-label`].textContent = labels[key];
    const byId = new Map(packs.map((pack) => [pack.id, pack]));
    fields.character.replaceChildren(...packs.map(({ name, id }) => new Option(name, id)));
    if (byId.has(characterId)) fields.character.value = characterId;
    fields.character.addEventListener("change", () => selectPack(byId.get(fields.character.value)));
    fields.pause.disabled = fields.replay.disabled = fields.state.disabled = false;
    selectPack(byId.get(fields.character.value));
  }).catch(() => { fields.status.textContent = labels.unavailable; });
})();
