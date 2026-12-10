import type { McpServer } from '@modelcontextprotocol/server'
import type { SceneOperations } from '../../operations'
import type { SceneViewHost } from '../view-scene'
import { registerCompareRender } from './compare-render'
import { registerDesignVariantTools } from './design-variants'
import { registerGenerateVariants } from './generate-variants'

/**
 * Register the variant-generation MCP tools against shared scene operations.
 */
export function registerVariantTools(
  server: McpServer,
  bridge: SceneOperations,
  views?: SceneViewHost,
): void {
  registerGenerateVariants(server, bridge)
  if (bridge.variants) {
    registerDesignVariantTools(server, bridge)
    registerCompareRender(server, bridge, views)
  }
}

export { registerDesignVariantTools, resolveSide } from './design-variants'
export {
  generateVariantsInput,
  generateVariantsOutput,
  registerGenerateVariants,
} from './generate-variants'
export {
  applyMutation,
  describeVariant,
  type MutationKind,
  mulberry32,
  type Rng,
} from './mutations'
