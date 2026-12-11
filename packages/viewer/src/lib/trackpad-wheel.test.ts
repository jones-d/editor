import { describe, expect, test } from 'bun:test'
import {
  createWheelClassifier,
  isApplePlatform,
  pinchDollyDelta,
  readWheelPreference,
  type WheelSample,
} from './trackpad-wheel'

const sample = (over: Partial<WheelSample>): WheelSample => ({
  deltaX: 0,
  deltaY: 0,
  deltaMode: 0,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  timeStamp: 0,
  ...over,
})

describe('wheel classifier', () => {
  test('a pinch zooms whatever else is true', () => {
    const classify = createWheelClassifier()
    expect(classify(sample({ deltaY: -2.5, ctrlKey: true, wheelDeltaY: 120 }))).toBe('pinch')
  })

  test('a mouse wheel notch still zooms', () => {
    const classify = createWheelClassifier()
    expect(classify(sample({ deltaY: 4, wheelDeltaY: -120 }))).toBe('mouse-wheel')
    expect(classify(sample({ deltaY: 3, deltaMode: 1 }))).toBe('mouse-wheel')
  })

  test('a two-finger scroll pans, and orbits with Shift or Option', () => {
    const classify = createWheelClassifier()
    expect(classify(sample({ deltaY: 3, wheelDeltaY: -9 }))).toBe('pan')
    expect(classify(sample({ deltaX: 5, deltaY: 0, wheelDeltaY: 0, timeStamp: 2000 }))).toBe('pan')
    expect(classify(sample({ deltaY: 3, wheelDeltaY: -9, shiftKey: true, timeStamp: 4000 }))).toBe(
      'orbit',
    )
    expect(classify(sample({ deltaY: 3, wheelDeltaY: -9, altKey: true, timeStamp: 6000 }))).toBe(
      'orbit',
    )
  })

  test('a scroll that passes through a notch-sized delta stays a scroll', () => {
    const classify = createWheelClassifier()
    expect(classify(sample({ deltaY: 3, wheelDeltaY: -9, timeStamp: 0 }))).toBe('pan')
    expect(classify(sample({ deltaY: 40, wheelDeltaY: -120, timeStamp: 16 }))).toBe('pan')
    // Long after the gesture, the same event reads as a wheel again.
    expect(classify(sample({ deltaY: 40, wheelDeltaY: -120, timeStamp: 5000 }))).toBe('mouse-wheel')
  })

  test('the stored preference overrides detection, but never the pinch', () => {
    const zoom = createWheelClassifier('zoom')
    expect(zoom(sample({ deltaY: 3, wheelDeltaY: -9 }))).toBe('mouse-wheel')
    const pan = createWheelClassifier('pan')
    expect(pan(sample({ deltaY: 4, wheelDeltaY: -120 }))).toBe('pan')
    expect(pan(sample({ deltaY: 4, ctrlKey: true }))).toBe('pinch')
  })
})

test('pinch delta is capped and zooms in for a spreading pinch', () => {
  expect(pinchDollyDelta(-4)).toBe(1)
  expect(pinchDollyDelta(-400)).toBe(3)
  expect(pinchDollyDelta(400)).toBe(-3)
})

test('preference and platform readers tolerate missing input', () => {
  expect(readWheelPreference(undefined)).toBe('auto')
  expect(readWheelPreference({ getItem: () => 'pan' })).toBe('pan')
  expect(readWheelPreference({ getItem: () => 'nonsense' })).toBe('auto')
  expect(
    readWheelPreference({
      getItem: () => {
        throw new Error('blocked')
      },
    }),
  ).toBe('auto')
  expect(isApplePlatform({ platform: 'MacIntel' })).toBe(true)
  expect(isApplePlatform({ platform: 'Win32', userAgent: 'Windows' })).toBe(false)
  expect(isApplePlatform(undefined)).toBe(false)
})
