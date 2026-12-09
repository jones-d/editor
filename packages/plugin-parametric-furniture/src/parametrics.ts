import type { ParametricDescriptor } from '@pascal-app/core'
import {
  EXTRAS_BY_KIND,
  FURNITURE_KINDS,
  type FurnitureExtraKey,
  MAX_DIMENSION_CM,
  MIN_DIMENSION_CM,
  RUG_MIN_HEIGHT_CM,
} from './params'
import type { ParametricFurnitureNode } from './schema'

const reads = (key: FurnitureExtraKey) => (node: ParametricFurnitureNode) =>
  EXTRAS_BY_KIND[node.kind]?.includes(key) ?? false

const dimension = (key: 'width_cm' | 'depth_cm', label: string) =>
  ({
    key,
    label,
    kind: 'number',
    unit: 'cm',
    min: MIN_DIMENSION_CM,
    max: MAX_DIMENSION_CM,
    step: 1,
  }) as const

/**
 * The inspector: every parameter, written straight to the node, so an edit
 * rebuilds the geometry and the plan and is saved with the scene. An extra
 * shows only for the kinds that read it.
 */
export const furnitureParametrics: ParametricDescriptor<ParametricFurnitureNode> = {
  groups: [
    {
      label: 'Furniture',
      fields: [
        { key: 'kind', label: 'Kind', kind: 'enum', options: FURNITURE_KINDS },
        { key: 'colour', label: 'Colour', kind: 'color' },
      ],
    },
    {
      label: 'Dimensions',
      fields: [
        dimension('width_cm', 'Width'),
        dimension('depth_cm', 'Depth'),
        {
          key: 'height_cm',
          label: 'Height',
          kind: 'number',
          unit: 'cm',
          min: RUG_MIN_HEIGHT_CM,
          max: MAX_DIMENSION_CM,
          step: 0.5,
        },
      ],
    },
    {
      label: 'Options',
      fields: [
        {
          key: 'arm_width_cm',
          label: 'Arm width',
          kind: 'number',
          unit: 'cm',
          min: 1,
          max: 100,
          step: 1,
          visibleIf: reads('arm_width_cm'),
        },
        {
          key: 'seat_height_cm',
          label: 'Seat height',
          kind: 'number',
          unit: 'cm',
          min: 1,
          max: 150,
          step: 1,
          visibleIf: reads('seat_height_cm'),
        },
        {
          key: 'headboard_height_cm',
          label: 'Headboard above mattress',
          kind: 'number',
          unit: 'cm',
          min: 0,
          max: 200,
          step: 1,
          visibleIf: reads('headboard_height_cm'),
        },
        {
          key: 'door_count',
          label: 'Doors',
          kind: 'number',
          min: 1,
          max: 8,
          step: 1,
          visibleIf: reads('door_count'),
        },
        {
          key: 'top_thickness_cm',
          label: 'Top thickness',
          kind: 'number',
          unit: 'cm',
          min: 0.5,
          max: 20,
          step: 0.5,
          visibleIf: reads('top_thickness_cm'),
        },
        {
          key: 'shelf_count',
          label: 'Shelves',
          kind: 'number',
          min: 2,
          max: 20,
          step: 1,
          visibleIf: reads('shelf_count'),
        },
      ],
    },
    { label: 'Position', fields: [{ key: 'position', kind: 'vec3' }] },
  ],
}
