import type { GeometryContext } from '@pascal-app/core'
import { createDefaultMaterial, type RenderShading } from '@pascal-app/viewer'
import { BoxGeometry, Group, type Material, Mesh } from 'three'
import { furnitureParts, toneColour } from './parts'
import type { ParametricFurnitureNode } from './schema'

/**
 * The piece as a group of box meshes named after their parts, in the node's
 * own frame (origin on the floor at the centre of the footprint). Pure: the
 * node alone decides every vertex.
 */
export function buildFurnitureGeometry(
  node: ParametricFurnitureNode,
  _ctx?: GeometryContext,
  shading: RenderShading = 'rendered',
): Group {
  const group = new Group()
  group.name = 'parametric-furniture-geometry'
  const materials = new Map<number, Material>()
  for (const part of furnitureParts(node)) {
    let material = materials.get(part.tone)
    if (!material) {
      material = createDefaultMaterial(toneColour(node.colour, part.tone), 0.85, shading)
      materials.set(part.tone, material)
    }
    const mesh = new Mesh(new BoxGeometry(...part.size), material)
    mesh.name = `furniture-${part.name}`
    mesh.position.set(...part.center)
    mesh.castShadow = true
    mesh.receiveShadow = true
    group.add(mesh)
  }
  return group
}
