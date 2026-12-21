export interface MobileChromeScrollState {
  collapsed: boolean;
  lastScrollTop: number;
  lockUntilMs: number;
}

export interface MobileChromeScrollSample {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  nowMs: number;
}

export const MOBILE_CHROME_TOP_EXPAND_THRESHOLD = 16;
export const MOBILE_CHROME_COLLAPSE_SCROLL_TOP = 48;
export const MOBILE_CHROME_COLLAPSE_DELTA = 14;
export const MOBILE_CHROME_EXPAND_DELTA = 14;
export const MOBILE_CHROME_TRANSITION_LOCK_MS = 280;

export function createInitialMobileChromeScrollState(): MobileChromeScrollState {
  return {
    collapsed: false,
    lastScrollTop: 0,
    lockUntilMs: 0,
  };
}

export function nextMobileChromeScrollState(
  state: MobileChromeScrollState,
  sample: MobileChromeScrollSample,
): MobileChromeScrollState {
  const clampedTop = Math.max(0, sample.scrollTop);
  const maxScrollTop = Math.max(0, sample.scrollHeight - sample.clientHeight);

  // Ignore layout-shift scroll events while the collapse/expand CSS transition runs.
  if (sample.nowMs < state.lockUntilMs) {
    return {
      collapsed: state.collapsed,
      lastScrollTop: Math.min(clampedTop, maxScrollTop > 0 ? maxScrollTop : clampedTop),
      lockUntilMs: state.lockUntilMs,
    };
  }

  // Always expand when returning to the top of the scroll container.
  if (clampedTop <= MOBILE_CHROME_TOP_EXPAND_THRESHOLD) {
    if (state.collapsed) {
      return {
        collapsed: false,
        lastScrollTop: clampedTop,
        lockUntilMs: sample.nowMs + MOBILE_CHROME_TRANSITION_LOCK_MS,
      };
    }
    return {
      collapsed: false,
      lastScrollTop: clampedTop,
      lockUntilMs: state.lockUntilMs,
    };
  }

  // Ignore iOS/mobile rubber-band overscroll past the bottom edge.
  if (maxScrollTop > 0 && sample.scrollTop > maxScrollTop) {
    return {
      collapsed: state.collapsed,
      lastScrollTop: maxScrollTop,
      lockUntilMs: state.lockUntilMs,
    };
  }

  const delta = clampedTop - state.lastScrollTop;

  if (!state.collapsed) {
    if (delta >= MOBILE_CHROME_COLLAPSE_DELTA && clampedTop >= MOBILE_CHROME_COLLAPSE_SCROLL_TOP) {
      return {
        collapsed: true,
        lastScrollTop: clampedTop,
        lockUntilMs: sample.nowMs + MOBILE_CHROME_TRANSITION_LOCK_MS,
      };
    }
    // Track upward movement so the next downward gesture measures from the higher anchor,
    // while keeping the anchor fixed during small downward increments until threshold is met.
    return {
      collapsed: false,
      lastScrollTop: delta < 0 ? clampedTop : state.lastScrollTop,
      lockUntilMs: state.lockUntilMs,
    };
  }

  if (delta <= -MOBILE_CHROME_EXPAND_DELTA) {
    return {
      collapsed: false,
      lastScrollTop: clampedTop,
      lockUntilMs: sample.nowMs + MOBILE_CHROME_TRANSITION_LOCK_MS,
    };
  }

  // Track continued downward movement so reversing upward expands promptly after the threshold.
  return {
    collapsed: true,
    lastScrollTop: delta > 0 ? clampedTop : state.lastScrollTop,
    lockUntilMs: state.lockUntilMs,
  };
}
