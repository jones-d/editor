import type { NodeDefinition } from '@pascal-app/core'
import { buildFurnitureFloorplan } from './floorplan'
import { furnitureParametrics } from './parametrics'
import { PARAMETRIC_FURNITURE_KIND, ParametricFurnitureNode } from './schema'

export type ParametricFurnitureDefinition = NodeDefinition<typeof ParametricFurnitureNode> & {
  kind: typeof PARAMETRIC_FURNITURE_KIND
}

/**
 * Everything about the kind that needs no renderer: schema, defaults,
 * capabilities, inspector and 2D plan. A server registers this one so it can
 * validate and place the kind without loading three.js; the editor registers
 * `parametricFurnitureDefinition`, which adds the 3D geometry.
 */
export const parametricFurnitureHeadlessDefinition: ParametricFurnitureDefinition = {
  kind: PARAMETRIC_FURNITURE_KIND,
  schemaVersion: 1,
  schema: ParametricFurnitureNode,
  category: 'furnish',
  snapProfile: 'item',
  defaults: () => ({
    object: 'node',
    parentId: null,
    visible: true,
    metadata: {},
    position: [0, 0, 0],
    rotation: [0, 0, 0],
    kind: 'box',
    width_cm: 100,
    depth_cm: 50,
    height_cm: 50,
    colour: '#b8b2a7',
  }),
  capabilities: {
    movable: { axes: ['x', 'z'], gridSnap: true },
    rotatable: {
      axes: ['y'],
      snapAngles: Array.from({ length: 8 }, (_, i) => (i * Math.PI) / 4),
    },
    selectable: { hitVolume: 'bbox' },
    duplicable: true,
    deletable: true,
    groupable: true,
    snappable: {},
    floorPlaced: {
      footprint: (node) => {
        const piece = node as unknown as ParametricFurnitureNode
        return {
          dimensions: [piece.width_cm / 100, piece.height_cm / 100, piece.depth_cm / 100] as [
            number,
            number,
            number,
          ],
          rotation: piece.rotation,
        }
      },
      // A rug lies under other furniture; everything else is a solid obstacle.
      collides: (node) => (node as unknown as ParametricFurnitureNode).kind !== 'rug',
    },
  },
  parametrics: furnitureParametrics,
  floorplan: buildFurnitureFloorplan,
  presentation: {
    label: 'Parametric furniture',
    description: 'Furniture built from its dimensions: sofa, bed, table, wardrobe and more.',
    icon: { kind: 'iconify', name: 'lucide:armchair' },
    paletteSection: 'furnish',
    hidden: true,
  },
  mcp: {
    description:
      'A piece of furniture built from box primitives whose outer bounding box equals width_cm × depth_cm × height_cm exactly. Create and edit it with create_furniture / update_furniture / list_furniture.',
  },
}
