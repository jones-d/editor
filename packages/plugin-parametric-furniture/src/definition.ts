import {
  type ParametricFurnitureDefinition,
  parametricFurnitureHeadlessDefinition,
} from './definition.headless'
import { buildFurnitureGeometry } from './geometry'
import { resolveExtras } from './params'

/** The kind as the editor loads it: the headless definition plus its 3D geometry. */
export const parametricFurnitureDefinition: ParametricFurnitureDefinition = {
  ...parametricFurnitureHeadlessDefinition,
  geometry: buildFurnitureGeometry,
  geometryChildTypes: [],
  geometryKey: (node) =>
    JSON.stringify([
      node.kind,
      node.width_cm,
      node.depth_cm,
      node.height_cm,
      node.colour,
      resolveExtras(node),
    ]),
}
