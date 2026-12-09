import { describe, expect, test } from 'bun:test'
import type { AnyNodeDefinition, GeometryContext } from '@pascal-app/core'
import { nodeRegistry, registerNode } from '@pascal-app/core'
import { parametricFurnitureHeadlessDefinition } from './definition.headless'
import { buildFurnitureFloorplan } from './floorplan'
import { furnitureParametrics } from './parametrics'
import { formatFootprint, validateFurnitureParams } from './params'
import { ParametricFurnitureNode } from './schema'

const sofa = { kind: 'sofa', width_cm: 220, depth_cm: 95, height_cm: 85 }
const fields = (input: Parameters<typeof validateFurnitureParams>[0]) =>
  validateFurnitureParams(input).map((issue) => issue.field)

describe('furniture parameter validation', () => {
  test('accepts a plain sofa', () => {
    expect(validateFurnitureParams({ ...sofa, colour: '#6B7a8f' })).toEqual([])
  })

  test('dimensions must be 5 to 600 cm', () => {
    expect(fields({ ...sofa, width_cm: 4.9 })).toEqual(['width_cm'])
    expect(fields({ ...sofa, depth_cm: 601 })).toEqual(['depth_cm'])
    expect(fields({ ...sofa, height_cm: Number.NaN })).toEqual(['height_cm'])
    expect(validateFurnitureParams({ ...sofa, width_cm: 700 })[0]?.message).toBe(
      'width_cm must be between 5 and 600 cm; got 700',
    )
    expect(fields({ ...sofa, width_cm: 5, depth_cm: 600 })).toEqual([])
  })

  test('only a rug may be thinner than 5 cm', () => {
    expect(fields({ kind: 'rug', width_cm: 200, depth_cm: 140, height_cm: 1.5 })).toEqual([])
    expect(fields({ kind: 'rug', width_cm: 200, depth_cm: 140, height_cm: 30 })).toEqual([
      'height_cm',
    ])
    expect(fields({ kind: 'box', width_cm: 200, depth_cm: 140, height_cm: 1.5 })).toEqual([
      'height_cm',
    ])
  })

  test('kind must be from the list', () => {
    const issues = validateFurnitureParams({ ...sofa, kind: 'hammock' })
    expect(issues.map((issue) => issue.field)).toEqual(['kind'])
    expect(issues[0]?.message).toContain('box, sofa, armchair, bed')
  })

  test('colour must be a six-digit hex', () => {
    expect(fields({ ...sofa, colour: 'red' })).toEqual(['colour'])
    expect(fields({ ...sofa, colour: '#fff' })).toEqual(['colour'])
  })

  test('extras are checked against the kind and the outer box', () => {
    expect(fields({ ...sofa, extras: { arm_width_cm: 20, seat_height_cm: 42 } })).toEqual([])
    expect(fields({ ...sofa, extras: { door_count: 2 } })).toEqual(['extras.door_count'])
    expect(fields({ ...sofa, extras: { cup_holders: 2 } })).toEqual(['extras.cup_holders'])
    expect(fields({ ...sofa, extras: { arm_width_cm: 150 } })).toEqual(['extras.arm_width_cm'])
    expect(fields({ ...sofa, extras: { seat_height_cm: 85 } })).toEqual(['extras.seat_height_cm'])
    expect(
      fields({
        kind: 'wardrobe',
        width_cm: 150,
        depth_cm: 60,
        height_cm: 200,
        extras: { door_count: 2.5 },
      }),
    ).toEqual(['extras.door_count'])
    expect(
      fields({
        kind: 'shelving',
        width_cm: 80,
        depth_cm: 30,
        height_cm: 200,
        extras: { shelf_count: 1 },
      }),
    ).toEqual(['extras.shelf_count'])
    expect(
      fields({
        kind: 'bed',
        width_cm: 160,
        depth_cm: 200,
        height_cm: 95,
        extras: { headboard_height_cm: 0 },
      }),
    ).toEqual([])
  })
})

describe('parametric furniture node', () => {
  test('the schema fills defaults and rejects out-of-range values', () => {
    const node = ParametricFurnitureNode.parse({ kind: 'table' })
    expect(node.type).toBe('parametric-furniture')
    expect(node.id.startsWith('pfurn_')).toBe(true)
    expect(node.position).toEqual([0, 0, 0])
    expect(ParametricFurnitureNode.safeParse({ kind: 'table', width_cm: 601 }).success).toBe(false)
    expect(ParametricFurnitureNode.safeParse({ kind: 'hammock' }).success).toBe(false)
    expect(ParametricFurnitureNode.safeParse({ kind: 'table', colour: 'red' }).success).toBe(false)
  })

  test('the definition registers and its defaults satisfy its schema', () => {
    const restore = nodeRegistry._snapshot()
    try {
      registerNode(parametricFurnitureHeadlessDefinition as unknown as AnyNodeDefinition)
      const def = nodeRegistry.get('parametric-furniture')
      expect(def?.schema).toBe(ParametricFurnitureNode)
      expect(
        ParametricFurnitureNode.safeParse({
          id: 'pfurn_a',
          type: 'parametric-furniture',
          ...parametricFurnitureHeadlessDefinition.defaults?.(),
        }).success,
      ).toBe(true)
    } finally {
      restore()
    }
  })

  test('the inspector lists every parameter, extras only for the kinds that read them', () => {
    const all = furnitureParametrics.groups.flatMap((group) => group.fields)
    expect(all.map((field) => field.key)).toEqual([
      'kind',
      'colour',
      'width_cm',
      'depth_cm',
      'height_cm',
      'arm_width_cm',
      'seat_height_cm',
      'headboard_height_cm',
      'door_count',
      'top_thickness_cm',
      'shelf_count',
      'position',
    ])
    const visible = (kind: string) => {
      const node = ParametricFurnitureNode.parse({ kind })
      return all.filter((field) => field.visibleIf?.(node)).map((field) => field.key)
    }
    expect(visible('sofa')).toEqual(['arm_width_cm', 'seat_height_cm'])
    expect(visible('bed')).toEqual(['headboard_height_cm'])
    expect(visible('wardrobe')).toEqual(['door_count'])
    expect(visible('table')).toEqual(['top_thickness_cm'])
    expect(visible('shelving')).toEqual(['shelf_count'])
    expect(visible('box')).toEqual([])
  })
})

describe('parametric furniture plan', () => {
  const node = ParametricFurnitureNode.parse({
    name: 'Blue sofa',
    kind: 'sofa',
    width_cm: 220,
    depth_cm: 95,
    height_cm: 85,
    position: [2, 0, 1.5],
    rotation: [0, Math.PI / 2, 0],
  })

  test('draws the exact footprint, turned with the node, and a label with name and W × D', () => {
    const plan = buildFurnitureFloorplan(node)
    if (plan.kind !== 'group') throw new Error('expected a group')
    const [outline, name, size] = plan.children
    if (outline?.kind !== 'group') throw new Error('expected the footprint group')
    expect(outline.transform).toEqual({ translate: [2, 1.5], rotate: -Math.PI / 2 })
    const rect = outline.children[0]
    if (rect?.kind !== 'rect') throw new Error('expected a rect')
    expect([rect.x, rect.y, rect.width, rect.height]).toEqual([-1.1, -0.475, 2.2, 0.95])
    expect(name).toMatchObject({ kind: 'text', text: 'Blue sofa', x: 2 })
    expect(size).toMatchObject({ kind: 'text', text: '220 × 95 cm', x: 2 })
  })

  test('falls back to the kind when unnamed and shows a move handle when selected', () => {
    const plan = buildFurnitureFloorplan({ ...node, name: undefined }, {
      viewState: { selected: true },
    } as unknown as GeometryContext)
    if (plan.kind !== 'group') throw new Error('expected a group')
    expect(plan.children[1]).toMatchObject({ kind: 'text', text: 'sofa' })
    expect(plan.children.at(-1)).toEqual({ kind: 'move-handle', point: [2, 1.5] })
  })

  test('formats fractional sizes to a millimetre', () => {
    expect(formatFootprint(37.5, 12.34)).toBe('37.5 × 12.3 cm')
  })
})
