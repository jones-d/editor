import type { AnyNodeDefinition, Plugin } from '@pascal-app/core'
import { parametricFurnitureDefinition } from './definition'

/**
 * The plugin manifest. A host either loads it with `loadPlugin` (the kind is
 * then gated on the project's `installedPlugins`) or registers its node
 * definitions directly, which keeps the kind enabled in every project.
 */
export const parametricFurniturePlugin: Plugin = {
  id: 'local:parametric-furniture',
  apiVersion: 1,
  nodes: [parametricFurnitureDefinition as unknown as AnyNodeDefinition],
}

export { parametricFurnitureDefinition } from './definition'
export { buildFurnitureGeometry } from './geometry'
export * from './headless'
