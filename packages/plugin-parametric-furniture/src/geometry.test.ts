import { describe, expect, test } from 'bun:test'
import { Box3 } from 'three'
import { buildFurnitureGeometry } from './geometry'
import { EXTRAS_BY_KIND, FURNITURE_KINDS, type FurnitureParams } from './params'
import { furnitureParts, partsBounds } from './parts'
import { ParametricFurnitureNode } from './schema'

const MM = 0.001

const cases: Array<Omit<FurnitureParams, 'kind'> & { label: string }> = [
  { label: 'typical', width_cm: 220, depth_cm: 95, height_cm: 85, colour: '#6b7a8f' },
  { label: 'smallest', width_cm: 5, depth_cm: 5, height_cm: 5, colour: '#000000' },
  { label: 'largest', width_cm: 600, depth_cm: 600, height_cm: 600, colour: '#ffffff' },
  { label: 'tall and thin', width_cm: 37.5, depth_cm: 12.3, height_cm: 241.7, colour: '#123456' },
  {
    label: 'extras at their limits',
    width_cm: 180,
    depth_cm: 200,
    height_cm: 110,
    colour: '#abcdef',
    arm_width_cm: 89,
    seat_height_cm: 109,
    headboard_height_cm: 109,
    door_count: 8,
    top_thickness_cm: 109,
    shelf_count: 20,
  },
  {
    label: 'extras beyond the box',
    width_cm: 60,
    depth_cm: 40,
    height_cm: 30,
    colour: '#abcdef',
    arm_width_cm: 500,
    seat_height_cm: 500,
    headboard_height_cm: 500,
    top_thickness_cm: 500,
  },
  {
    label: 'no headboard, thin top',
    width_cm: 140,
    depth_cm: 200,
    height_cm: 50,
    colour: '#abcdef',
    headboard_height_cm: 0,
    top_thickness_cm: 0.5,
    shelf_count: 2,
    door_count: 1,
  },
]

function expectOuterBox(
  bounds: { min: ArrayLike<number>; max: ArrayLike<number> },
  params: FurnitureParams,
) {
  const [w, d, h] = [params.width_cm / 100, params.depth_cm / 100, params.height_cm / 100]
  const expected = { min: [-w / 2, 0, -d / 2], max: [w / 2, h, d / 2] }
  for (const axis of [0, 1, 2]) {
    expect(Math.abs((bounds.min[axis] as number) - (expected.min[axis] as number))).toBeLessThan(MM)
    expect(Math.abs((bounds.max[axis] as number) - (expected.max[axis] as number))).toBeLessThan(MM)
  }
}

describe('parametric furniture geometry', () => {
  for (const kind of FURNITURE_KINDS) {
    for (const { label, ...dimensions } of cases) {
      const params: FurnitureParams = { ...dimensions, kind }

      test(`${kind}, ${label}: parts span exactly the outer box`, () => {
        const parts = furnitureParts(params)
        expect(parts.length).toBeGreaterThan(0)
        for (const part of parts) for (const side of part.size) expect(side).toBeGreaterThan(0)
        expectOuterBox(partsBounds(parts), params)
      })

      test(`${kind}, ${label}: meshes span exactly the outer box`, () => {
        const node = ParametricFurnitureNode.parse({ id: 'pfurn_test', ...params })
        const group = buildFurnitureGeometry(node)
        group.updateMatrixWorld(true)
        const box = new Box3().setFromObject(group)
        expectOuterBox({ min: box.min.toArray(), max: box.max.toArray() }, params)
      })
    }
  }

  test('each kind is built from the primitives its name promises', () => {
    const names = (kind: FurnitureParams['kind'], extras: Partial<FurnitureParams> = {}) =>
      furnitureParts({
        kind,
        width_cm: 200,
        depth_cm: 100,
        height_cm: 90,
        colour: '#888888',
        ...extras,
      }).map((part) => part.name)
    expect(names('sofa')).toEqual(['base', 'back', 'arm-left', 'arm-right'])
    expect(names('bed')).toEqual(['frame', 'mattress', 'headboard'])
    expect(names('table').filter((name) => name.startsWith('leg-'))).toHaveLength(4)
    expect(names('table')).toContain('top')
    expect(names('wardrobe', { door_count: 3 }).filter((n) => n.startsWith('door-'))).toHaveLength(
      3,
    )
    expect(
      names('shelving', { shelf_count: 5 }).filter((n) => n.startsWith('shelf-')),
    ).toHaveLength(5)
    expect(names('box')).toEqual(['body'])
  })

  test('the extras a kind reads change its parts', () => {
    const base = { width_cm: 200, depth_cm: 100, height_cm: 90, colour: '#888888' }
    const part = (params: FurnitureParams, name: string) =>
      furnitureParts(params).find((candidate) => candidate.name === name)
    expect(part({ ...base, kind: 'sofa', arm_width_cm: 25 }, 'arm-left')?.size[0]).toBeCloseTo(0.25)
    expect(part({ ...base, kind: 'sofa', seat_height_cm: 42 }, 'base')?.size[1]).toBeCloseTo(0.42)
    expect(part({ ...base, kind: 'table', top_thickness_cm: 4 }, 'top')?.size[1]).toBeCloseTo(0.04)
    const headboard = part({ ...base, kind: 'bed', headboard_height_cm: 40 }, 'headboard')
    const mattress = part({ ...base, kind: 'bed', headboard_height_cm: 40 }, 'mattress')
    expect((mattress?.center[1] ?? 0) + (mattress?.size[1] ?? 0) / 2).toBeCloseTo(0.5)
    expect((headboard?.center[1] ?? 0) + (headboard?.size[1] ?? 0) / 2).toBeCloseTo(0.9)
  })

  test('every kind declares which extras it reads', () => {
    expect(Object.keys(EXTRAS_BY_KIND).sort()).toEqual([...FURNITURE_KINDS].sort())
  })
})
