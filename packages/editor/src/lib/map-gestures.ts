/**
 * Map-style two-finger navigation, as in Apple Maps and Google Maps:
 *
 * - drag both fingers            -> pan
 * - pinch                        -> zoom
 * - twist                        -> rotate (after a small threshold, so a pinch does not wobble)
 * - drag both fingers up or down, side by side -> tilt
 *
 * A gesture is one thing or the other for its whole life: it starts `pending`,
 * and becomes `tilt` or `navigate` once the fingers have moved enough to tell.
 */
export type Point = { x: number; y: number }

export type TwoFingerStep =
  | { mode: 'pending' }
  | { mode: 'tilt'; tiltY: number }
  | { mode: 'navigate'; panX: number; panY: number; scale: number; rotation: number }

/** Movement, in px, before the gesture is classified. */
const DECIDE_PX = 10
/** Twist, in radians, before rotation engages. */
export const TWIST_THRESHOLD = (8 * Math.PI) / 180

const distance = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.y - a.y)
const angle = (a: Point, b: Point) => Math.atan2(b.y - a.y, b.x - a.x)
const centroid = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })

/** Smallest signed difference between two angles. */
export function angleDelta(from: number, to: number): number {
  let d = to - from
  while (d > Math.PI) d -= Math.PI * 2
  while (d < -Math.PI) d += Math.PI * 2
  return d
}

/** Rotation that only starts flowing once the cumulative twist passes the threshold. */
export function createTwistGate(threshold = TWIST_THRESHOLD) {
  let accumulated = 0
  let engaged = false
  return (delta: number): number => {
    if (engaged) return delta
    accumulated += delta
    if (Math.abs(accumulated) < threshold) return 0
    engaged = true
    return 0
  }
}

export function createTwoFingerTracker(startA: Point, startB: Point) {
  let lastA = startA
  let lastB = startB
  let mode: 'pending' | 'tilt' | 'navigate' = 'pending'
  const twist = createTwistGate()

  const decide = (a: Point, b: Point): 'pending' | 'tilt' | 'navigate' => {
    const moveA = { x: a.x - startA.x, y: a.y - startA.y }
    const moveB = { x: b.x - startB.x, y: b.y - startB.y }
    if (Math.max(Math.hypot(moveA.x, moveA.y), Math.hypot(moveB.x, moveB.y)) < DECIDE_PX) {
      return 'pending'
    }
    const sideBySide = Math.abs(startB.x - startA.x) > Math.abs(startB.y - startA.y)
    const sameWay = Math.sign(moveA.y) === Math.sign(moveB.y) && moveA.y !== 0
    const vertical =
      Math.abs(moveA.y) > 2 * Math.abs(moveA.x) && Math.abs(moveB.y) > 2 * Math.abs(moveB.x)
    const together =
      Math.abs(moveA.y - moveB.y) < Math.max(Math.abs(moveA.y), Math.abs(moveB.y)) * 0.6
    return sideBySide && sameWay && vertical && together ? 'tilt' : 'navigate'
  }

  return (a: Point, b: Point): TwoFingerStep => {
    if (mode === 'pending') {
      mode = decide(a, b)
      if (mode === 'pending') return { mode }
      // Classified: measure from here so the decision distance is not replayed as a jump.
      lastA = a
      lastB = b
    }
    const previous = centroid(lastA, lastB)
    const current = centroid(a, b)
    const step: TwoFingerStep =
      mode === 'tilt'
        ? { mode, tiltY: current.y - previous.y }
        : {
            mode,
            panX: current.x - previous.x,
            panY: current.y - previous.y,
            scale: distance(a, b) / Math.max(distance(lastA, lastB), 1),
            rotation: twist(angleDelta(angle(lastA, lastB), angle(a, b))),
          }
    lastA = a
    lastB = b
    return step
  }
}

/** The dolly/zoom delta the camera helpers need to scale the view by exactly `scale`. */
export function dollyDeltaForScale(scale: number, dollySpeed: number): number {
  if (!(scale > 0) || !(dollySpeed > 0)) return 0
  return Math.log(scale) / (dollySpeed * Math.log(0.95))
}
