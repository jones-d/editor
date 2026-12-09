/**
 * Trackpad navigation for Apple devices.
 *
 * A browser reports a trackpad's two-finger scroll, a trackpad pinch and a mouse
 * wheel all as `wheel` events. Treating every one as "zoom" leaves a trackpad
 * with no way to pan or orbit short of a right-click drag, and turns a scroll
 * with momentum into a lurching zoom. This sorts them:
 *
 * - pinch (the browser sets `ctrlKey`)      -> zoom toward the cursor
 * - two-finger scroll                       -> pan
 * - two-finger scroll with Shift or Option  -> orbit
 * - mouse wheel                             -> zoom, as before
 */
export type WheelGesture = 'mouse-wheel' | 'pinch' | 'pan' | 'orbit'
export type WheelPreference = 'auto' | 'zoom' | 'pan'

export type WheelSample = {
  deltaX: number
  deltaY: number
  deltaMode: number
  ctrlKey: boolean
  shiftKey: boolean
  altKey: boolean
  /** Legacy `wheelDeltaY`: a mouse wheel reports whole notches of 120. */
  wheelDeltaY?: number
  timeStamp: number
}

/** A trackpad gesture keeps its classification across the gaps in its momentum tail. */
const GESTURE_GAP_MS = 400
const WHEEL_NOTCH = 120

export const WHEEL_PREFERENCE_KEY = 'pascal:wheel-navigation'

export function readWheelPreference(
  storage: Pick<Storage, 'getItem'> | undefined,
): WheelPreference {
  try {
    const value = storage?.getItem(WHEEL_PREFERENCE_KEY)
    return value === 'zoom' || value === 'pan' ? value : 'auto'
  } catch {
    return 'auto'
  }
}

export function isApplePlatform(
  nav: { platform?: string; userAgent?: string } | undefined,
): boolean {
  if (!nav) return false
  return /Mac|iPhone|iPad|iPod/.test(`${nav.platform ?? ''} ${nav.userAgent ?? ''}`)
}

function looksLikeMouseWheel(sample: WheelSample): boolean {
  // Lines or pages, not pixels: only a wheel reports those.
  if (sample.deltaMode !== 0) return true
  if (sample.deltaX !== 0) return false
  const notches = sample.wheelDeltaY
  if (notches === undefined || notches === 0) return false
  return Math.abs(notches) % WHEEL_NOTCH === 0
}

export function createWheelClassifier(preference: WheelPreference = 'auto') {
  let trackpadUntil = Number.NEGATIVE_INFINITY

  return (sample: WheelSample): WheelGesture => {
    if (sample.ctrlKey) return 'pinch'
    if (preference === 'zoom') return 'mouse-wheel'

    const insideTrackpadGesture = sample.timeStamp <= trackpadUntil
    if (preference !== 'pan' && !insideTrackpadGesture && looksLikeMouseWheel(sample)) {
      return 'mouse-wheel'
    }

    trackpadUntil = sample.timeStamp + GESTURE_GAP_MS
    return sample.shiftKey || sample.altKey ? 'orbit' : 'pan'
  }
}

/** Pinch deltas arrive small and frequent; cap one event so a fast pinch cannot leap. */
export function pinchDollyDelta(deltaY: number): number {
  const delta = -deltaY / 4
  return Math.max(-3, Math.min(3, delta))
}
