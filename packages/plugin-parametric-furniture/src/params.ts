/**
 * Parameters of a piece of parametric furniture, and the rules they obey.
 * Pure: no three.js, no scene access, so the MCP service, the geometry builder,
 * the 2D plan and the tests all read the same numbers.
 */

export const FURNITURE_KINDS = [
  'box',
  'sofa',
  'armchair',
  'bed',
  'wardrobe',
  'chest',
  'sideboard',
  'table',
  'desk',
  'chair',
  'shelving',
  'rug',
] as const
export type FurnitureKind = (typeof FURNITURE_KINDS)[number]

export const MIN_DIMENSION_CM = 5
export const MAX_DIMENSION_CM = 600
/** A rug is a mat, so its height alone may go below the 5 cm floor. */
export const RUG_MIN_HEIGHT_CM = 0.5
export const RUG_MAX_HEIGHT_CM = 10

export const EXTRA_KEYS = [
  'arm_width_cm',
  'seat_height_cm',
  'headboard_height_cm',
  'door_count',
  'top_thickness_cm',
  'shelf_count',
] as const
export type FurnitureExtraKey = (typeof EXTRA_KEYS)[number]
export type FurnitureExtras = Partial<Record<FurnitureExtraKey, number>>

/** Which extras each kind reads; any other extra is refused for that kind. */
export const EXTRAS_BY_KIND: Record<FurnitureKind, readonly FurnitureExtraKey[]> = {
  box: [],
  sofa: ['arm_width_cm', 'seat_height_cm'],
  armchair: ['arm_width_cm', 'seat_height_cm'],
  bed: ['headboard_height_cm'],
  wardrobe: ['door_count'],
  chest: [],
  sideboard: ['door_count'],
  table: ['top_thickness_cm'],
  desk: ['top_thickness_cm'],
  chair: ['seat_height_cm'],
  shelving: ['shelf_count'],
  rug: [],
}

export type FurnitureParams = {
  kind: FurnitureKind
  width_cm: number
  depth_cm: number
  height_cm: number
  colour: string
} & FurnitureExtras

export const DEFAULT_COLOURS: Record<FurnitureKind, string> = {
  box: '#b8b2a7',
  sofa: '#6b7a8f',
  armchair: '#8a6f5c',
  bed: '#d9d2c5',
  wardrobe: '#c9b79c',
  chest: '#b08d62',
  sideboard: '#a67c52',
  table: '#a1785a',
  desk: '#8c7355',
  chair: '#70543e',
  shelving: '#d6cdb8',
  rug: '#9c4a3c',
}

export const HEX_COLOUR = /^#[0-9a-fA-F]{6}$/

const clamp = (value: number, min: number, max: number) =>
  max < min ? min : Math.min(max, Math.max(min, value))

/**
 * The extras a kind is built with: the stored value where there is one, else a
 * default that follows the outer dimensions. Always inside what the outer box
 * allows, so a live inspector edit that shrinks the box never yields geometry
 * outside it.
 */
export function resolveExtras(params: FurnitureParams): Required<FurnitureExtras> {
  const { kind, width_cm: w, height_cm: h } = params
  const seatDefault = kind === 'chair' ? h * 0.52 : h * 0.5
  return {
    arm_width_cm: clamp(params.arm_width_cm ?? Math.min(20, w * 0.12), 1, w / 2 - 1),
    seat_height_cm: clamp(params.seat_height_cm ?? seatDefault, 1, h - 1),
    headboard_height_cm: clamp(params.headboard_height_cm ?? h * 0.45, 0, h - 1),
    door_count: Math.round(clamp(params.door_count ?? clamp(Math.round(w / 50), 1, 4), 1, 8)),
    top_thickness_cm: clamp(params.top_thickness_cm ?? 3, 0.5, h - 1),
    shelf_count: Math.round(
      clamp(params.shelf_count ?? clamp(Math.round(h / 35) + 1, 2, 8), 2, 20),
    ),
  }
}

export type FurnitureIssue = { field: string; message: string }

/**
 * Every rule a set of parameters breaks, one message per field. Unknown fields
 * are the caller's to refuse; this checks the values.
 */
export function validateFurnitureParams(input: {
  kind: unknown
  width_cm: unknown
  depth_cm: unknown
  height_cm: unknown
  colour?: unknown
  extras?: Record<string, unknown>
}): FurnitureIssue[] {
  const issues: FurnitureIssue[] = []
  const kind = input.kind as FurnitureKind
  const kindOk = typeof input.kind === 'string' && FURNITURE_KINDS.includes(kind)
  if (!kindOk) {
    issues.push({
      field: 'kind',
      message: `kind must be one of ${FURNITURE_KINDS.join(', ')}; got ${JSON.stringify(input.kind)}`,
    })
  }
  const dimension = (field: 'width_cm' | 'depth_cm' | 'height_cm', min: number, max: number) => {
    const value = input[field]
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      issues.push({ field, message: `${field} must be a number of centimetres` })
      return undefined
    }
    if (value < min || value > max) {
      issues.push({
        field,
        message: `${field} must be between ${min} and ${max} cm; got ${value}`,
      })
      return undefined
    }
    return value
  }
  const width = dimension('width_cm', MIN_DIMENSION_CM, MAX_DIMENSION_CM)
  dimension('depth_cm', MIN_DIMENSION_CM, MAX_DIMENSION_CM)
  const height =
    kind === 'rug'
      ? dimension('height_cm', RUG_MIN_HEIGHT_CM, RUG_MAX_HEIGHT_CM)
      : dimension('height_cm', MIN_DIMENSION_CM, MAX_DIMENSION_CM)
  if (input.colour !== undefined) {
    if (typeof input.colour !== 'string' || !HEX_COLOUR.test(input.colour)) {
      issues.push({
        field: 'colour',
        message: `colour must be a hex colour like #a1b2c3; got ${JSON.stringify(input.colour)}`,
      })
    }
  }
  const allowed = kindOk ? EXTRAS_BY_KIND[kind] : EXTRA_KEYS
  for (const [key, value] of Object.entries(input.extras ?? {})) {
    if (value === undefined) continue
    const field = `extras.${key}`
    if (!(EXTRA_KEYS as readonly string[]).includes(key)) {
      issues.push({ field, message: `unknown extra; known extras: ${EXTRA_KEYS.join(', ')}` })
      continue
    }
    if (!(allowed as readonly string[]).includes(key)) {
      issues.push({
        field,
        message: `${key} does not apply to kind ${kind}; ${kind} takes ${allowed.length ? allowed.join(', ') : 'no extras'}`,
      })
      continue
    }
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      issues.push({ field, message: `${key} must be a number` })
      continue
    }
    const range = (min: number, max: number, unit = ' cm') => {
      if (value < min || value > max)
        issues.push({
          field,
          message: `${key} must be between ${min} and ${max}${unit} for these dimensions; got ${value}`,
        })
    }
    const whole = () => {
      if (!Number.isInteger(value)) issues.push({ field, message: `${key} must be a whole number` })
    }
    switch (key as FurnitureExtraKey) {
      case 'arm_width_cm':
        if (width !== undefined) range(1, Math.floor(width / 2 - 1))
        break
      case 'seat_height_cm':
      case 'top_thickness_cm':
        if (height !== undefined) range(1, height - 1)
        break
      case 'headboard_height_cm':
        if (height !== undefined) range(0, height - 1)
        break
      case 'door_count':
        whole()
        range(1, 8, '')
        break
      case 'shelf_count':
        whole()
        range(2, 20, '')
        break
    }
  }
  return issues
}

/** `220 × 95 cm`, the plan label's second line. */
export function formatFootprint(width_cm: number, depth_cm: number): string {
  const n = (value: number) => String(Math.round(value * 10) / 10)
  return `${n(width_cm)} × ${n(depth_cm)} cm`
}
