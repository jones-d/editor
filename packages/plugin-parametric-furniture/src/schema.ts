import { BaseNode, nodeType, objectId } from '@pascal-app/core'
import { z } from 'zod'
import {
  FURNITURE_KINDS,
  HEX_COLOUR,
  MAX_DIMENSION_CM,
  MIN_DIMENSION_CM,
  RUG_MIN_HEIGHT_CM,
} from './params'

export const PARAMETRIC_FURNITURE_KIND = 'parametric-furniture'

/**
 * A piece of furniture stored as its parameters. Dimensions are centimetres,
 * the unit furniture is specified in; `position` (metres, level-local) is the
 * centre of the footprint on the floor and `rotation[1]` the turn about the
 * vertical axis, as for shelves and items. The per-kind extras are optional:
 * unset, the geometry derives them from the outer dimensions.
 */
export const ParametricFurnitureNode = BaseNode.extend({
  id: objectId('pfurn'),
  type: nodeType(PARAMETRIC_FURNITURE_KIND),
  position: z.tuple([z.number(), z.number(), z.number()]).default([0, 0, 0]),
  rotation: z.tuple([z.number(), z.number(), z.number()]).default([0, 0, 0]),
  kind: z.enum(FURNITURE_KINDS).default('box'),
  width_cm: z.number().min(MIN_DIMENSION_CM).max(MAX_DIMENSION_CM).default(100),
  depth_cm: z.number().min(MIN_DIMENSION_CM).max(MAX_DIMENSION_CM).default(50),
  // The 5 cm floor applies to every kind but a rug; the tools enforce it per kind.
  height_cm: z.number().min(RUG_MIN_HEIGHT_CM).max(MAX_DIMENSION_CM).default(50),
  colour: z.string().regex(HEX_COLOUR).default('#b8b2a7'),
  arm_width_cm: z.number().positive().optional(),
  seat_height_cm: z.number().positive().optional(),
  headboard_height_cm: z.number().min(0).optional(),
  door_count: z.number().int().min(1).max(8).optional(),
  top_thickness_cm: z.number().positive().optional(),
  shelf_count: z.number().int().min(2).max(20).optional(),
})

export type ParametricFurnitureNode = z.infer<typeof ParametricFurnitureNode>
