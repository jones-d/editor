import { type FurnitureParams, resolveExtras } from './params'

/**
 * One box of a piece of furniture, in metres, in the piece's own frame: origin
 * on the floor at the centre of the footprint, +x along the width, +y up, +z
 * towards the front. `tone` scales the piece's colour (1 = as given).
 */
export type FurniturePart = {
  name: string
  size: [number, number, number]
  center: [number, number, number]
  tone: number
}

const CM = 0.01

/**
 * The boxes a piece is made of. Pure arithmetic over the parameters. The union
 * of the boxes spans exactly `width × height × depth`: every kind has a part on
 * each of the six faces of that outer box and none outside it.
 */
export function furnitureParts(params: FurnitureParams): FurniturePart[] {
  const W = params.width_cm * CM
  const D = params.depth_cm * CM
  const H = params.height_cm * CM
  const extras = resolveExtras(params)
  const parts: FurniturePart[] = []
  /** A box from its min corner and size; x and z measured from the footprint's min corner. */
  const box = (
    name: string,
    x: number,
    y: number,
    z: number,
    sx: number,
    sy: number,
    sz: number,
    tone = 1,
  ) => {
    if (sx <= 0 || sy <= 0 || sz <= 0) return
    parts.push({
      name,
      size: [sx, sy, sz],
      center: [x + sx / 2 - W / 2, y + sy / 2, z + sz / 2 - D / 2],
      tone,
    })
  }
  /** Four square legs in the corners, from the floor to `top`. */
  const legs = (top: number, side: number, tone = 0.7) => {
    box('leg-back-left', 0, 0, 0, side, top, side, tone)
    box('leg-back-right', W - side, 0, 0, side, top, side, tone)
    box('leg-front-left', 0, 0, D - side, side, top, side, tone)
    box('leg-front-right', W - side, 0, D - side, side, top, side, tone)
  }
  /** `count` fronts side by side on the front face between `y0` and `y1`. */
  const doors = (count: number, y0: number, y1: number, thickness: number) => {
    const gap = Math.min(0.004, W / count / 10)
    const each = W / count
    for (let i = 0; i < count; i++) {
      box(
        `door-${i + 1}`,
        i * each + gap / 2,
        y0,
        D - thickness,
        each - gap,
        y1 - y0,
        thickness,
        0.88,
      )
    }
  }
  const panel = Math.min(0.02, W / 4, D / 4, H / 4)

  switch (params.kind) {
    case 'box':
    case 'rug':
      box('body', 0, 0, 0, W, H, D)
      break

    case 'sofa':
    case 'armchair': {
      const seat = extras.seat_height_cm * CM
      const arm = extras.arm_width_cm * CM
      const back = Math.min(0.2, D * 0.25)
      const armTop = seat + (H - seat) * 0.45
      box('base', 0, 0, 0, W, seat, D)
      box('back', 0, seat, 0, W, H - seat, back, 0.9)
      box('arm-left', 0, seat, back, arm, armTop - seat, D - back, 0.82)
      box('arm-right', W - arm, seat, back, arm, armTop - seat, D - back, 0.82)
      break
    }

    case 'bed': {
      const headboard = extras.headboard_height_cm * CM
      const mattressTop = H - headboard
      const frameTop = mattressTop * 0.55
      const headboardDepth = headboard > 0 ? Math.min(0.08, D * 0.1) : 0
      const inset = Math.min(0.02, W / 10, D / 10)
      box('frame', 0, 0, 0, W, frameTop, D, 0.7)
      box(
        'mattress',
        inset,
        frameTop,
        headboardDepth,
        W - 2 * inset,
        mattressTop - frameTop,
        D - headboardDepth - (headboard > 0 ? inset : 0),
      )
      box('headboard', 0, frameTop, 0, W, H - frameTop, headboardDepth, 0.8)
      break
    }

    case 'wardrobe': {
      box('carcass', 0, 0, 0, W, H, D - panel)
      doors(extras.door_count, 0, H, panel)
      break
    }

    case 'chest': {
      box('carcass', 0, 0, 0, W, H, D - panel)
      const drawers = Math.max(1, Math.min(6, Math.round(params.height_cm / 22)))
      const gap = Math.min(0.004, H / drawers / 10)
      const each = H / drawers
      for (let i = 0; i < drawers; i++) {
        box(`drawer-${i + 1}`, 0, i * each + gap / 2, D - panel, W, each - gap, panel, 0.88)
      }
      break
    }

    case 'sideboard': {
      const leg = Math.min(0.12, H * 0.2)
      const side = Math.min(0.04, W / 4, D / 4)
      legs(leg, side)
      box('carcass', 0, leg, 0, W, H - leg, D - panel)
      doors(extras.door_count, leg, H, panel)
      break
    }

    case 'table': {
      const top = extras.top_thickness_cm * CM
      const side = Math.min(0.06, W / 4, D / 4)
      box('top', 0, H - top, 0, W, top, D)
      legs(H - top, side)
      break
    }

    case 'desk': {
      const top = extras.top_thickness_cm * CM
      box('top', 0, H - top, 0, W, top, D)
      box('side-left', 0, 0, 0, panel, H - top, D, 0.85)
      box('side-right', W - panel, 0, 0, panel, H - top, D, 0.85)
      const modesty = (H - top) * 0.5
      box('modesty-panel', panel, H - top - modesty, 0, W - 2 * panel, modesty, panel, 0.8)
      break
    }

    case 'chair': {
      const seatTop = extras.seat_height_cm * CM
      const seat = Math.min(0.05, seatTop / 2)
      const side = Math.min(0.04, W / 4, D / 4)
      legs(seatTop - seat, side)
      box('seat', 0, seatTop - seat, 0, W, seat, D)
      box('back', 0, seatTop, 0, W, H - seatTop, side, 0.9)
      break
    }

    case 'shelving': {
      const count = extras.shelf_count
      const board = Math.min(panel, H / (count * 2))
      box('side-left', 0, 0, 0, panel, H, D, 0.85)
      box('side-right', W - panel, 0, 0, panel, H, D, 0.85)
      box('back', panel, 0, 0, W - 2 * panel, H, Math.min(0.005, D / 4), 0.75)
      for (let i = 0; i < count; i++) {
        const y = ((H - board) * i) / (count - 1)
        box(`shelf-${i + 1}`, panel, y, 0, W - 2 * panel, board, D)
      }
      break
    }
  }
  return parts
}

/** Min and max corner of the union of the parts, in metres. */
export function partsBounds(parts: readonly FurniturePart[]): {
  min: [number, number, number]
  max: [number, number, number]
} {
  const min: [number, number, number] = [Infinity, Infinity, Infinity]
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity]
  for (const part of parts) {
    for (const axis of [0, 1, 2] as const) {
      min[axis] = Math.min(min[axis], part.center[axis] - part.size[axis] / 2)
      max[axis] = Math.max(max[axis], part.center[axis] + part.size[axis] / 2)
    }
  }
  return { min, max }
}

/** The colour scaled towards black by `tone` (1 = unchanged). */
export function toneColour(hex: string, tone: number): string {
  const channel = (offset: number) =>
    Math.max(
      0,
      Math.min(255, Math.round(Number.parseInt(hex.slice(offset, offset + 2), 16) * tone)),
    )
      .toString(16)
      .padStart(2, '0')
  return `#${channel(1)}${channel(3)}${channel(5)}`
}
