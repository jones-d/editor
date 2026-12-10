import type { McpServer } from '@modelcontextprotocol/server'
import { sceneViewPlan } from '@pascal-app/core/agent-operations'
import { refuse, viewSceneTool } from '@pascal-app/core/agent-tools'
import type { AnyNode } from '@pascal-app/core/schema'
import { z } from 'zod'
import type { SceneOperations } from '../../operations'
import { READ_ONLY_TOOL_ANNOTATIONS } from '../annotations'
import { refusalResult } from '../errors'
import type { SceneViewCapture, SceneViewHost } from '../view-scene'
import { baselineId, REF_HELP, resolveSide } from './design-variants'

const { photo: _photo, lighting: _lighting, ...viewpointInput } = viewSceneTool.input

/** The same viewpoint rendered on two states of a project: the before and the after picture. */
export function registerCompareRender(
  server: McpServer,
  operations: SceneOperations,
  views?: SceneViewHost,
) {
  server.registerTool(
    'compare_render',
    {
      title: 'Render before and after',
      description: `Two pictures from one viewpoint: state \`a\` ("before", default "baseline") then state \`b\` ("after", default: the loaded variant). Each side is ${REF_HELP} The viewpoint takes view_scene's camera fields and is worked out on \`b\`, then reused unchanged on \`a\`. A past version must be branched first (branch_from_version) to be rendered. Takes about 20 s per picture.`,
      inputSchema: z.object({
        a: z.string().min(1).max(200).optional(),
        b: z.string().min(1).max(200).optional(),
        project: z.string().min(1).max(200).optional(),
        ...viewpointInput,
      }),
      annotations: READ_ONLY_TOOL_ANNOTATIONS,
    },
    async ({ a, b, project, ...viewpoint }) => {
      try {
        if (!views)
          refuse(
            'view_unavailable',
            'This Pascal server has no editor to render with: use compare for the change list.',
          )
        const baseline = await baselineId(operations, project)
        const activeId = operations.getActiveScene()?.id
        const defaultB = activeId && activeId !== baseline ? activeId : undefined
        if (!b && !defaultB)
          refuse('compare_needs_b', 'Say what to compare the as-is house with: pass `b`.')
        const before = await resolveSide(operations, baseline, a ?? 'baseline')
        const after = await resolveSide(operations, baseline, (b ?? defaultB) as string)
        for (const side of [before, after]) {
          if (side.historical)
            refuse(
              'version_not_renderable',
              `"${side.ref}" is a past version: branch_from_version makes it a variant that can be rendered.`,
            )
        }
        const { pose, size, interior, presentation } = sceneViewPlan(
          after.graph.nodes as Record<string, AnyNode>,
          viewpoint,
        )
        const shots: SceneViewCapture[] = []
        for (const side of [before, after]) {
          shots.push(
            await views!.capture({
              projectId: side.sceneId,
              pose,
              size,
              ...(interior ? { interior } : {}),
              ...(presentation ? { presentation } : {}),
            }),
          )
        }
        const describe = (side: typeof before) => ({
          ref: side.ref,
          label: side.label,
          sceneId: side.sceneId,
          version: side.version,
        })
        const payload = {
          status: 'rendered',
          project: baseline,
          camera: pose,
          a: describe(before),
          b: describe(after),
          compareUrl: `/compare/${before.sceneId}/${after.sceneId}`,
        }
        return {
          content: [
            { type: 'text' as const, text: JSON.stringify(payload) },
            ...[before, after].flatMap((side, i) => [
              { type: 'text' as const, text: `${i === 0 ? 'Before' : 'After'}: ${side.label}` },
              {
                type: 'image' as const,
                data: Buffer.from(shots[i]!.image).toString('base64'),
                mimeType: shots[i]!.mimeType,
              },
            ]),
          ],
        }
      } catch (error) {
        return refusalResult(error)
      }
    },
  )
}
