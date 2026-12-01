(function () {
  const validNumber = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;

  function normalizeBehavior(raw, states, frame) {
    if (raw == null) return null;
    const { height, headFraction, animations, patDuration, idleDelay, idleActions } = raw;
    const hasState = (name) => typeof name === "string" && Object.hasOwn(states, name);
    if (!validNumber(height, 64, 512) || !validNumber(Math.round(height * frame.width / frame.height), 32, 1024)
      || !Number.isFinite(headFraction) || headFraction <= 0 || headFraction >= 1
      || !["pat", "drag", "thinking", "speaking"].every((key) => hasState(animations?.[key]))
      || !validNumber(patDuration, 100, 10000)
      || !Array.isArray(idleDelay) || idleDelay.length !== 2
      || !validNumber(idleDelay[0], 1000, 3600000) || !validNumber(idleDelay[1], idleDelay[0], 3600000)
      || !Array.isArray(idleActions) || idleActions.length > 32
      || idleActions.some((item) => !hasState(item?.state) || !validNumber(item.duration, 100, 60000))) {
      throw new Error("invalid_behavior");
    }
    return { height, headFraction, patDuration, idleDelay: [...idleDelay],
      animations: { pat: animations.pat, drag: animations.drag, thinking: animations.thinking, speaking: animations.speaking },
      idleActions: idleActions.map(({ state, duration }) => ({ state, duration })) };
  }

  function displaySize(behavior, frame) {
    return behavior ? { width: Math.round(behavior.height * frame.width / frame.height), height: behavior.height }
      : { width: 192, height: 208 };
  }

  function clickTarget(point, headFraction) {
    if (!(point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1)) return null;
    return point.y < headFraction ? "head" : "body";
  }

  function isMovement(dx, dy) {
    return Math.abs(dx) > 4 || Math.abs(dy) > 4;
  }

  // Drag > chat > head pat > ambient action > standing.
  function create(behavior, { show, schedule, cancel, canIdle, random = Math.random }) {
    let dragging = false;
    let chat = null;
    let expression = null;
    let temporary = null;
    let timer;
    let generation = 0;
    let idleAllowed;

    function after(delay, callback) {
      const ticket = generation;
      timer = schedule(() => { if (ticket === generation) callback(); }, delay);
    }

    function render() {
      ++generation;
      cancel(timer);
      idleAllowed = canIdle();
      show(dragging ? behavior.animations.drag : chat ? expression || behavior.animations[chat] : temporary?.state || "idle");
      if (dragging || chat) return;
      if (temporary) {
        after(temporary.duration, () => { temporary = null; render(); });
      } else if (behavior.idleActions.length && idleAllowed) {
        const [min, max] = behavior.idleDelay;
        after(min + random() * (max - min), () => {
          if (canIdle()) temporary = behavior.idleActions[Math.floor(random() * behavior.idleActions.length)];
          render();
        });
      }
    }

    return {
      setDragging(value) {
        if (dragging === value) return;
        dragging = value;
        temporary = null;
        render();
      },
      setChat(phase, nextExpression = null) {
        if (chat === phase && expression === nextExpression) return;
        chat = phase;
        expression = nextExpression;
        temporary = null;
        render();
      },
      pat() {
        if (dragging || chat) return;
        temporary = { state: behavior.animations.pat, duration: behavior.patDuration };
        render();
      },
      idleAvailabilityChanged() {
        const allowed = canIdle();
        if (allowed === idleAllowed) return;
        idleAllowed = allowed;
        if (temporary && !behavior.idleActions.includes(temporary)) return;
        if (!allowed) temporary = null;
        render();
      },
      dispose() { ++generation; cancel(timer); },
    };
  }

  const api = { normalizeBehavior, displaySize, clickTarget, isMovement, create };
  if (typeof module !== "undefined") module.exports = api;
  else window.DesktopPetBehavior = api;
})();
