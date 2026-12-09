import { describe, expect, test } from 'bun:test'
import {
  angleDelta,
  createTwistGate,
  createTwoFingerTracker,
  dollyDeltaForScale,
} from './map-gestures'

describe('two-finger map gestures', () => {
  test('stays pending until the fingers move', () => {
    const step = createTwoFingerTracker({ x: 100, y: 100 }, { x: 200, y: 100 })
    expect(step({ x: 102, y: 101 }, { x: 201, y: 100 }).mode).toBe('pending')
  })

  test('side-by-side fingers dragged up together tilt, and keep tilting', () => {
    const step = createTwoFingerTracker({ x: 100, y: 300 }, { x: 200, y: 300 })
    expect(step({ x: 101, y: 280 }, { x: 200, y: 281 }).mode).toBe('tilt')
    const next = step({ x: 130, y: 260 }, { x: 230, y: 261 })
    expect(next).toEqual({ mode: 'tilt', tiltY: -20 })
  })

  test('a sideways drag pans', () => {
    const step = createTwoFingerTracker({ x: 100, y: 300 }, { x: 200, y: 300 })
    step({ x: 120, y: 300 }, { x: 220, y: 300 })
    const next = step({ x: 150, y: 310 }, { x: 250, y: 310 })
    expect(next).toMatchObject({ mode: 'navigate', panX: 30, panY: 10, scale: 1, rotation: 0 })
  })

  test('a pinch scales by the finger distance and does not rotate', () => {
    const step = createTwoFingerTracker({ x: 100, y: 300 }, { x: 200, y: 300 })
    step({ x: 80, y: 300 }, { x: 220, y: 300 })
    const next = step({ x: 60, y: 300 }, { x: 240, y: 300 })
    expect(next.mode).toBe('navigate')
    if (next.mode === 'navigate') {
      expect(next.scale).toBeCloseTo(180 / 140)
      expect(next.rotation).toBe(0)
    }
  })

  test('fingers stacked vertically never tilt', () => {
    const step = createTwoFingerTracker({ x: 100, y: 100 }, { x: 100, y: 300 })
    expect(step({ x: 100, y: 80 }, { x: 100, y: 280 }).mode).toBe('navigate')
  })

  test('twist is held back until past the threshold, then flows', () => {
    const gate = createTwistGate(0.1)
    expect(gate(0.04)).toBe(0)
    expect(gate(0.04)).toBe(0)
    expect(gate(0.04)).toBe(0)
    expect(gate(0.04)).toBe(0.04)
    expect(gate(-0.02)).toBe(-0.02)
  })

  test('angle differences wrap', () => {
    expect(angleDelta(3.1, -3.1)).toBeCloseTo(Math.PI * 2 - 6.2)
  })

  test('dolly delta reproduces the scale', () => {
    const delta = dollyDeltaForScale(2, 0.6)
    expect(0.95 ** (delta * 0.6)).toBeCloseTo(2)
    expect(delta).toBeLessThan(0)
    expect(dollyDeltaForScale(1, 1)).toBeCloseTo(0)
  })
})
