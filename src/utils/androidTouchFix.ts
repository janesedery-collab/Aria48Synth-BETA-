import { unlockAudioContextSync } from '../components/AudioEngine';

let installed = false;

const CLICKABLE_SELECTOR =
  'button, [role="button"], a[href], summary, label, input[type="checkbox"], input[type="radio"], select, [data-clickable]';

function isElementDisabled(el: Element): boolean {
  if ((el as HTMLButtonElement).disabled === true) return true;
  if (el.getAttribute('aria-disabled') === 'true') return true;
  return false;
}

/**
 * Improves tap & click reliability on Android WebView / APK touchscreens:
 * 1) Unlocks Web Audio synchronously on first touch/pointer interaction.
 * 2) Recovers dropped taps when Android WebView cancels synthetic `click`
 *    due to micro finger movement (<= 18px) or nested SVG/icon hit targets.
 * 3) Suppresses trailing native clicks if the fallback already fired, so
 *    buttons and file pickers never double-trigger.
 */
export function initAndroidTouchClickFix(): void {
  if (installed || typeof window === 'undefined' || typeof document === 'undefined') {
    return;
  }
  installed = true;

  let activeTouch: {
    id: number;
    x: number;
    y: number;
    time: number;
    targetEl: HTMLElement | null;
  } | null = null;

  let pendingFallbackTimer: ReturnType<typeof setTimeout> | null = null;
  let lastSyntheticTarget: HTMLElement | null = null;
  let lastSyntheticUntil = 0;

  const clearPending = () => {
    if (pendingFallbackTimer !== null) {
      clearTimeout(pendingFallbackTimer);
      pendingFallbackTimer = null;
    }
  };

  const unlockAudioOnGesture = () => {
    try {
      unlockAudioContextSync();
    } catch {}
  };

  window.addEventListener('pointerdown', unlockAudioOnGesture, { capture: true, passive: true });
  window.addEventListener(
    'touchstart',
    (e: TouchEvent) => {
      unlockAudioOnGesture();
      clearPending();
      if (e.touches.length !== 1) {
        activeTouch = null;
        return;
      }
      const touch = e.touches[0];
      const rawTarget = e.target instanceof Element ? e.target : null;
      const clickable = rawTarget?.closest(CLICKABLE_SELECTOR) as HTMLElement | null;
      if (!clickable || isElementDisabled(clickable)) {
        activeTouch = null;
        return;
      }
      activeTouch = {
        id: touch.identifier,
        x: touch.clientX,
        y: touch.clientY,
        time: performance.now(),
        targetEl: clickable,
      };
    },
    { capture: true, passive: true }
  );

  window.addEventListener(
    'touchcancel',
    () => {
      activeTouch = null;
      clearPending();
    },
    { capture: true, passive: true }
  );

  window.addEventListener(
    'click',
    (e: MouseEvent) => {
      unlockAudioOnGesture();
      const now = performance.now();
      const rawTarget = e.target instanceof Element ? e.target : null;

      // If this native click matches our already-dispatched synthetic fallback click, drop the duplicate
      if (
        e.isTrusted &&
        lastSyntheticTarget &&
        now <= lastSyntheticUntil &&
        rawTarget &&
        (lastSyntheticTarget === rawTarget || lastSyntheticTarget.contains(rawTarget))
      ) {
        e.preventDefault();
        e.stopImmediatePropagation();
        lastSyntheticTarget = null;
        lastSyntheticUntil = 0;
        return;
      }

      // Native click fired normally -> cancel any pending fallback
      clearPending();
      activeTouch = null;
    },
    { capture: true }
  );

  window.addEventListener(
    'touchend',
    (e: TouchEvent) => {
      if (!activeTouch || e.defaultPrevented) {
        activeTouch = null;
        return;
      }

      let endedTouch: Touch | null = null;
      for (let i = 0; i < e.changedTouches.length; i++) {
        if (e.changedTouches[i].identifier === activeTouch.id) {
          endedTouch = e.changedTouches[i];
          break;
        }
      }
      if (!endedTouch) return;

      const tap = activeTouch;
      activeTouch = null;

      const dx = endedTouch.clientX - tap.x;
      const dy = endedTouch.clientY - tap.y;
      const distSq = dx * dx + dy * dy;
      const elapsed = performance.now() - tap.time;

      if (distSq > 18 * 18 || elapsed > 550) return;

      const targetEl = tap.targetEl;
      if (!targetEl || !targetEl.isConnected || isElementDisabled(targetEl)) return;

      // Verify release point is still reasonably near the target element (tolerance 14px)
      const rect = targetEl.getBoundingClientRect();
      if (
        endedTouch.clientX < rect.left - 14 ||
        endedTouch.clientX > rect.right + 14 ||
        endedTouch.clientY < rect.top - 14 ||
        endedTouch.clientY > rect.bottom + 14
      ) {
        return;
      }

      clearPending();
      pendingFallbackTimer = setTimeout(() => {
        pendingFallbackTimer = null;
        if (!targetEl.isConnected || isElementDisabled(targetEl)) return;

        lastSyntheticTarget = targetEl;
        lastSyntheticUntil = performance.now() + 360;

        try {
          if (targetEl.tagName === 'INPUT' || targetEl.tagName === 'SELECT' || targetEl.tagName === 'TEXTAREA') {
            targetEl.focus({ preventScroll: true });
          }
          targetEl.click();
        } catch {
          targetEl.dispatchEvent(
            new MouseEvent('click', {
              bubbles: true,
              cancelable: true,
              view: window,
              clientX: endedTouch!.clientX,
              clientY: endedTouch!.clientY,
            })
          );
        }
      }, 65);
    },
    { capture: true, passive: true }
  );
}
