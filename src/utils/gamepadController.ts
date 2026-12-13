/**
 * Universal Gamepad / Gaming Controller UI Navigation & Transport Engine
 * Supports:
 * - Standard XInput / Xbox Series / Xbox One / Steam Deck / 8BitDo ('standard' mapping)
 * - Raw HID DualShock 4 / DualSense (054c) & Nintendo Switch Pro / Joy-Con (057e)
 * - Generic USB DirectInput / Retro pads using POV hat axes[9] / axes[7] or axes[6]/axes[7]
 */

export interface GamepadControllerCallbacks {
  onTogglePlay: () => void;
  onStop: () => void;
  onTogglePlayMode: () => void;
  onCycleTab: (direction: 1 | -1) => void;
  onAdjustBpm: (delta: number) => void;
  onSelectPatternOffset: (delta: number) => void;
  onEscape: () => void;
}

interface NormalizedPadState {
  up: boolean;
  down: boolean;
  left: boolean;
  right: boolean;
  a: boolean;
  b: boolean;
  x: boolean;
  y: boolean;
  lb: boolean;
  rb: boolean;
  lt: boolean;
  rt: boolean;
  select: boolean;
  start: boolean;
  scrollY: number;
  scrollX: number;
}

const FOCUSABLE_SELECTOR = [
  'button:not([disabled]):not([tabindex="-1"])',
  '[role="button"]:not([aria-disabled="true"]):not([tabindex="-1"])',
  'a[href]:not([tabindex="-1"])',
  'input:not([disabled]):not([type="hidden"]):not([tabindex="-1"])',
  'select:not([disabled]):not([tabindex="-1"])',
  'textarea:not([disabled]):not([tabindex="-1"])',
  '[tabindex]:not([tabindex="-1"]):not([disabled])',
  '[data-clickable]:not([aria-disabled="true"])',
].join(',');

function readButtonPressed(gp: Gamepad, idx: number): boolean {
  const b = gp.buttons[idx];
  if (!b) return false;
  return b.pressed || (typeof b.value === 'number' && b.value > 0.5);
}

function readAxisCentered(
  axes: readonly number[],
  idx: number,
  resting: number[],
  deadzone = 0.42
): number {
  const raw = axes[idx];
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 0;
  const base = resting[idx] ?? 0;
  // Ignore unmoved resting axes (e.g. Linux triggers resting at -1)
  if (Math.abs(base) > 0.75 && Math.abs(raw - base) < 0.25) return 0;
  const delta = Math.abs(base) > 0.75 ? (raw - base) * 0.5 : raw;
  return Math.abs(delta) >= deadzone ? delta : 0;
}

function readHatDirection(val: number | undefined): { up: boolean; down: boolean; left: boolean; right: boolean } {
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    return { up: false, down: false, left: false, right: false };
  }
  // Standard W3C/Linux HID POV hat values in [-1..+1]:
  // -1.0 = Up, -0.714 = Up-Right, -0.428 = Right, -0.143 = Down-Right,
  //  0.143 = Down, 0.428 = Down-Left, 0.714 = Left, 1.0 = Up-Left, >1.05 or neutral = center
  if (val > 1.05) {
    return { up: false, down: false, left: false, right: false };
  }
  // Wait: many browsers report neutral hat as +3.28 or +1.28; center/0 is sometimes neutral on non-hat axes
  const candidates = [
    { target: -1.0, up: true, down: false, left: false, right: false },
    { target: -0.714, up: true, down: false, left: false, right: true },
    { target: -0.428, up: false, down: false, left: false, right: true },
    { target: -0.143, up: false, down: true, left: false, right: true },
    { target: 0.143, up: false, down: true, left: false, right: false },
    { target: 0.428, up: false, down: true, left: true, right: false },
    { target: 0.714, up: false, down: false, left: true, right: false },
    { target: 1.0, up: true, down: false, left: true, right: false },
  ];
  for (const c of candidates) {
    if (Math.abs(val - c.target) < 0.11) {
      return { up: c.up, down: c.down, left: c.left, right: c.right };
    }
  }
  return { up: false, down: false, left: false, right: false };
}

function normalizeGamepadState(gp: Gamepad, restingAxes: number[]): NormalizedPadState {
  const idLower = (gp.id || '').toLowerCase();
  const isNintendo =
    idLower.includes('057e') ||
    idLower.includes('nintendo') ||
    idLower.includes('switch') ||
    idLower.includes('joy-con') ||
    idLower.includes('pro controller');
  const isSony =
    idLower.includes('054c') ||
    idLower.includes('dualshock') ||
    idLower.includes('dualsense') ||
    idLower.includes('playstation') ||
    idLower.includes('wireless controller');

  const isStandard = gp.mapping === 'standard';
  const axes = gp.axes || [];

  const lx = readAxisCentered(axes, 0, restingAxes, 0.45);
  const ly = readAxisCentered(axes, 1, restingAxes, 0.45);
  const rx = readAxisCentered(axes, isStandard ? 2 : axes.length >= 4 ? 2 : -1, restingAxes, 0.25);
  const ry = readAxisCentered(axes, isStandard ? 3 : axes.length >= 4 ? 3 : -1, restingAxes, 0.25);

  let up = ly < -0.45;
  let down = ly > 0.45;
  let left = lx < -0.45;
  let right = lx > 0.45;

  if (isStandard) {
    up = up || readButtonPressed(gp, 12);
    down = down || readButtonPressed(gp, 13);
    left = left || readButtonPressed(gp, 14);
    right = right || readButtonPressed(gp, 15);
  } else {
    // Generic DirectInput / raw USB HID D-pad (buttons 12..15, axes[9]/axes[7] POV hat, or axes[6]/axes[7] pair)
    if (gp.buttons.length > 15) {
      up = up || readButtonPressed(gp, 12);
      down = down || readButtonPressed(gp, 13);
      left = left || readButtonPressed(gp, 14);
      right = right || readButtonPressed(gp, 15);
    }
    if (axes.length >= 10 && Math.abs(axes[9] - (restingAxes[9] ?? axes[9])) > 0.05) {
      const h = readHatDirection(axes[9]);
      up = up || h.up;
      down = down || h.down;
      left = left || h.left;
      right = right || h.right;
    } else if (axes.length >= 8 && Math.abs((restingAxes[7] ?? 0)) <= 1.05) {
      const ax6 = readAxisCentered(axes, 6, restingAxes, 0.5);
      const ax7 = readAxisCentered(axes, 7, restingAxes, 0.5);
      if (ax6 < -0.5) left = true;
      if (ax6 > 0.5) right = true;
      if (ax7 < -0.5) up = true;
      if (ax7 > 0.5) down = true;
    }
  }

  let a = false;
  let b = false;
  let x = false;
  let y = false;
  let lb = false;
  let rb = false;
  let lt = false;
  let rt = false;
  let select = false;
  let start = false;

  if (isStandard) {
    // Nintendo physical layout has B at bottom (buttons[0]) and A on right (buttons[1])
    if (isNintendo) {
      a = readButtonPressed(gp, 1);
      b = readButtonPressed(gp, 0);
      x = readButtonPressed(gp, 3);
      y = readButtonPressed(gp, 2);
    } else {
      a = readButtonPressed(gp, 0);
      b = readButtonPressed(gp, 1);
      x = readButtonPressed(gp, 2);
      y = readButtonPressed(gp, 3);
    }
    lb = readButtonPressed(gp, 4);
    rb = readButtonPressed(gp, 5);
    lt = readButtonPressed(gp, 6);
    rt = readButtonPressed(gp, 7);
    select = readButtonPressed(gp, 8);
    start = readButtonPressed(gp, 9);
  } else if (isSony) {
    // Raw PlayStation HID mapping: 0=Square, 1=Cross, 2=Circle, 3=Triangle, 4=L1, 5=R1, 6=L2, 7=R2, 8=Share, 9=Options
    a = readButtonPressed(gp, 1);
    b = readButtonPressed(gp, 2);
    x = readButtonPressed(gp, 0);
    y = readButtonPressed(gp, 3);
    lb = readButtonPressed(gp, 4);
    rb = readButtonPressed(gp, 5);
    lt = readButtonPressed(gp, 6) || readAxisCentered(axes, 3, restingAxes, 0.5) > 0.5;
    rt = readButtonPressed(gp, 7) || readAxisCentered(axes, 4, restingAxes, 0.5) > 0.5;
    select = readButtonPressed(gp, 8);
    start = readButtonPressed(gp, 9);
  } else if (isNintendo) {
    // Raw Switch HID mapping: 0=B, 1=A, 2=Y, 3=X, 4=L, 5=R, 6=ZL, 7=ZR, 8=-, 9=+
    a = readButtonPressed(gp, 1);
    b = readButtonPressed(gp, 0);
    x = readButtonPressed(gp, 3);
    y = readButtonPressed(gp, 2);
    lb = readButtonPressed(gp, 4);
    rb = readButtonPressed(gp, 5);
    lt = readButtonPressed(gp, 6);
    rt = readButtonPressed(gp, 7);
    select = readButtonPressed(gp, 8);
    start = readButtonPressed(gp, 9);
  } else {
    // Generic 4..12 button USB / DirectInput controller
    a = readButtonPressed(gp, 0);
    b = readButtonPressed(gp, 1);
    x = readButtonPressed(gp, 2);
    y = readButtonPressed(gp, 3);
    lb = readButtonPressed(gp, 4);
    rb = readButtonPressed(gp, 5);
    lt = readButtonPressed(gp, 6);
    rt = readButtonPressed(gp, 7);
    select = readButtonPressed(gp, 8);
    start = readButtonPressed(gp, 9);
  }

  return {
    up,
    down,
    left,
    right,
    a,
    b,
    x,
    y,
    lb,
    rb,
    lt,
    rt,
    select,
    start,
    scrollX: rx,
    scrollY: ry,
  };
}

function isElementVisible(el: HTMLElement): boolean {
  if (!el.isConnected) return false;
  const style = window.getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
    return false;
  }
  const rect = el.getBoundingClientRect();
  return rect.width > 1 && rect.height > 1;
}

function getNavigationRoot(): ParentNode {
  const overlays = Array.from(
    document.querySelectorAll<HTMLElement>('.fixed.inset-0, [role="dialog"], [data-gamepad-modal="true"]')
  ).filter((el) => el.id !== 'soundfont-loading-overlay' && isElementVisible(el));
  if (overlays.length > 0) {
    return overlays[overlays.length - 1];
  }
  return document;
}

function collectFocusableElements(): HTMLElement[] {
  const root = getNavigationRoot();
  const raw = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
  return raw.filter((el) => {
    if (el.closest('#soundfont-loading-overlay')) return false;
    return isElementVisible(el);
  });
}

function setGamepadFocus(el: HTMLElement | null, prevFocused: HTMLElement | null): HTMLElement | null {
  if (prevFocused && prevFocused !== el) {
    prevFocused.removeAttribute('data-gamepad-focus');
  }
  if (!el) return null;
  el.setAttribute('data-gamepad-focus', 'true');
  try {
    el.focus({ preventScroll: true });
  } catch {}
  try {
    el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
  } catch {}
  return el;
}

function pickSpatialNext(
  current: HTMLElement | null,
  candidates: HTMLElement[],
  dir: 'up' | 'down' | 'left' | 'right'
): HTMLElement | null {
  if (candidates.length === 0) return null;
  if (!current || !candidates.includes(current)) {
    return candidates[0];
  }

  const curRect = current.getBoundingClientRect();
  const cx = curRect.left + curRect.width * 0.5;
  const cy = curRect.top + curRect.height * 0.5;

  let best: HTMLElement | null = null;
  let bestScore = Infinity;

  for (const cand of candidates) {
    if (cand === current) continue;
    const r = cand.getBoundingClientRect();
    const tx = r.left + r.width * 0.5;
    const ty = r.top + r.height * 0.5;
    const dx = tx - cx;
    const dy = ty - cy;

    let primary = 0;
    let ortho = 0;
    if (dir === 'up') {
      if (dy >= -4) continue;
      primary = -dy;
      ortho = Math.abs(dx);
    } else if (dir === 'down') {
      if (dy <= 4) continue;
      primary = dy;
      ortho = Math.abs(dx);
    } else if (dir === 'left') {
      if (dx >= -4) continue;
      primary = -dx;
      ortho = Math.abs(dy);
    } else {
      if (dx <= 4) continue;
      primary = dx;
      ortho = Math.abs(dy);
    }

    const score = primary + ortho * 2.25;
    if (score < bestScore) {
      bestScore = score;
      best = cand;
    }
  }

  if (best) return best;

  // Wrap cleanly to opposite edge in DOM order if nothing sits strictly further in that direction
  const curIdx = candidates.indexOf(current);
  if (dir === 'left' || dir === 'up') {
    return candidates[(curIdx - 1 + candidates.length) % candidates.length];
  }
  return candidates[(curIdx + 1) % candidates.length];
}

function activateFocusedElement(el: HTMLElement | null) {
  if (!el || !isElementVisible(el)) return;
  if (el instanceof HTMLSelectElement) {
    if (el.options.length > 0) {
      el.selectedIndex = (el.selectedIndex + 1) % el.options.length;
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
    return;
  }
  if (el instanceof HTMLInputElement && el.type === 'range') {
    const min = Number(el.min || 0);
    const max = Number(el.max || 100);
    const step = Number(el.step || 1) || 1;
    const cur = Number(el.value || min);
    const next = cur + step > max ? min : cur + step;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    setter?.call(el, String(next));
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return;
  }
  el.click();
}

function adjustRangeElement(el: HTMLElement | null, dir: -1 | 1): boolean {
  if (!(el instanceof HTMLInputElement) || el.type !== 'range') return false;
  const min = Number(el.min || 0);
  const max = Number(el.max || 100);
  const rawStep = Number(el.step || 1);
  const span = Math.max(1, max - min);
  const step = rawStep > 0 ? Math.max(rawStep, span >= 40 ? Math.round(span / 25) : rawStep) : 1;
  const cur = Number(el.value || min);
  const next = Math.max(min, Math.min(max, cur + dir * step));
  if (next === cur) return true;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(el, String(next));
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
}

export function registerGamepadController(callbacks: GamepadControllerCallbacks): () => void {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return () => {};
  }

  let rafId = 0;
  let focusedEl: HTMLElement | null = null;
  const prevStateByIndex = new Map<number, NormalizedPadState>();
  const restingAxesByIndex = new Map<number, number[]>();
  const dirHoldStart = new Map<string, number>();
  const dirLastRepeat = new Map<string, number>();

  const clearPointerFocus = () => {
    if (focusedEl) {
      focusedEl.removeAttribute('data-gamepad-focus');
      focusedEl = null;
    }
  };
  window.addEventListener('pointerdown', clearPointerFocus, { passive: true });
  window.addEventListener('mousedown', clearPointerFocus, { passive: true });

  const stepFocus = (dir: 'up' | 'down' | 'left' | 'right') => {
    if ((dir === 'left' || dir === 'right') && focusedEl && adjustRangeElement(focusedEl, dir === 'left' ? -1 : 1)) {
      return;
    }
    const candidates = collectFocusableElements();
    const next = pickSpatialNext(focusedEl, candidates, dir);
    focusedEl = setGamepadFocus(next, focusedEl);
  };

  const poll = () => {
    rafId = requestAnimationFrame(poll);
    const getGamepads = navigator.getGamepads?.bind(navigator);
    if (!getGamepads) return;

    const pads = getGamepads();
    const now = performance.now();

    for (let i = 0; i < pads.length; i++) {
      const gp = pads[i];
      if (!gp || !gp.connected) {
        prevStateByIndex.delete(i);
        restingAxesByIndex.delete(i);
        continue;
      }

      if (!restingAxesByIndex.has(gp.index)) {
        restingAxesByIndex.set(gp.index, Array.from(gp.axes || []));
      }
      const resting = restingAxesByIndex.get(gp.index)!;
      const cur = normalizeGamepadState(gp, resting);
      const prev = prevStateByIndex.get(gp.index);
      prevStateByIndex.set(gp.index, cur);

      if (!prev) continue;

      // Directional navigation with initial delay + smooth repeat
      const dirs: Array<['up' | 'down' | 'left' | 'right', boolean, boolean]> = [
        ['up', cur.up, prev.up],
        ['down', cur.down, prev.down],
        ['left', cur.left, prev.left],
        ['right', cur.right, prev.right],
      ];
      for (const [dName, pressed, wasPressed] of dirs) {
        const key = `${gp.index}:${dName}`;
        if (pressed && !wasPressed) {
          dirHoldStart.set(key, now);
          dirLastRepeat.set(key, now);
          stepFocus(dName);
        } else if (pressed && wasPressed) {
          const heldSince = dirHoldStart.get(key) ?? now;
          const lastRep = dirLastRepeat.get(key) ?? now;
          if (now - heldSince > 340 && now - lastRep > 110) {
            dirLastRepeat.set(key, now);
            stepFocus(dName);
          }
        } else {
          dirHoldStart.delete(key);
          dirLastRepeat.delete(key);
        }
      }

      // Face & shoulder buttons on rising edge
      if (cur.a && !prev.a) {
        if (!focusedEl || !isElementVisible(focusedEl)) {
          const candidates = collectFocusableElements();
          focusedEl = setGamepadFocus(candidates[0] || null, focusedEl);
        } else {
          activateFocusedElement(focusedEl);
        }
      }
      if (cur.b && !prev.b) {
        callbacks.onEscape();
      }
      if ((cur.x && !prev.x) || (cur.start && !prev.start)) {
        callbacks.onTogglePlay();
      }
      if (cur.y && !prev.y) {
        callbacks.onTogglePlayMode();
      }
      if (cur.lb && !prev.lb) {
        if (cur.select) callbacks.onSelectPatternOffset(-1);
        else callbacks.onCycleTab(-1);
      }
      if (cur.rb && !prev.rb) {
        if (cur.select) callbacks.onSelectPatternOffset(1);
        else callbacks.onCycleTab(1);
      }
      if (cur.lt && !prev.lt) {
        if (cur.select) callbacks.onSelectPatternOffset(-1);
        else callbacks.onAdjustBpm(-5);
      }
      if (cur.rt && !prev.rt) {
        if (cur.select) callbacks.onSelectPatternOffset(1);
        else callbacks.onAdjustBpm(5);
      }

      // Right analog stick smooth scrolling inside main viewport or open modal
      if (Math.abs(cur.scrollX) > 0.25 || Math.abs(cur.scrollY) > 0.25) {
        const root = getNavigationRoot();
        const scrollTarget =
          root instanceof HTMLElement
            ? root.querySelector<HTMLElement>('.overflow-y-auto') || root
            : document.querySelector<HTMLElement>('main.overflow-y-auto') || document.scrollingElement;
        if (scrollTarget && typeof scrollTarget.scrollBy === 'function') {
          scrollTarget.scrollBy({
            left: cur.scrollX * 16,
            top: cur.scrollY * 16,
            behavior: 'auto',
          });
        }
      }
    }
  };

  rafId = requestAnimationFrame(poll);

  return () => {
    cancelAnimationFrame(rafId);
    window.removeEventListener('pointerdown', clearPointerFocus);
    window.removeEventListener('mousedown', clearPointerFocus);
    clearPointerFocus();
  };
}
