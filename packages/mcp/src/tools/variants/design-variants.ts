import type { McpServer } from '@modelcontextprotocol/server'
import { refuse } from '@pascal-app/core/agent-tools'
import type { SceneGraph } from '@pascal-app/core/clone-scene-graph'
import { z } from 'zod'
import type { SceneOperations } from '../../operations'
import type { SceneWithGraph, VariantMeta, VariantStore } from '../../storage/types'
import { changeList, diffGraphs, type LooseGraph } from '../../storage/variant-delta'
import {
  ADDITIVE_TOOL_ANNOTATIONS,
  DESTRUCTIVE_TOOL_ANNOTATIONS,
  READ_ONLY_TOOL_ANNOTATIONS,
} from '../annotations'

/**
 * Before/after design variants. A project has one baseline (the "as is" house) and any number of
 * named variants. Each variant is its own scene id, so every other tool works on it unchanged, but
 * what is kept is only its differences from the baseline: a later change to the as-is house reaches
 * every variant.
 */

const PROJECT = z
  .string()
  .min(1)
  .max(64)
  .optional()
  .describe(
    'Project id of the as-is house (or the id of one of its variants). Leave out to use the project that is loaded.',
  )

export const REF_HELP =
  '"baseline" (the as-is house as it stands), a variant\'s name or id, or "v<number>" for an earlier version of the as-is house (e.g. "v120").'

function variantsOf(operations: SceneOperations): VariantStore {
  const variants = operations.variants
  if (!variants) refuse('variants_unavailable', 'This scene store does not keep design variants.')
  return variants
}

export async function baselineId(operations: SceneOperations, project: string | undefined) {
  const id = project ?? operations.getActiveScene()?.id
  if (!id) {
    refuse('no_project', 'No project is loaded. Pass the project id, or load the project first.')
  }
  const baseline = await variantsOf(operations).baselineOf(id)
  if (!baseline) refuse('scene_not_found', `No project with id "${id}".`, { id })
  return baseline
}

async function findVariant(
  operations: SceneOperations,
  baseline: string,
  ref: string,
): Promise<VariantMeta | null> {
  const wanted = ref.trim().toLowerCase()
  const all = await variantsOf(operations).listVariants(baseline)
  return (
    all.find((v) => v.id === wanted) ??
    all.find((v) => v.name.trim().toLowerCase() === wanted) ??
    null
  )
}

async function requireVariant(operations: SceneOperations, baseline: string, ref: string) {
  const variant = await findVariant(operations, baseline, ref)
  if (!variant) {
    const names = (await variantsOf(operations).listVariants(baseline)).map((v) => v.name)
    refuse('variant_not_found', `No variant "${ref}" in this project.`, { variants: names })
  }
  return variant
}

type Side = {
  ref: string
  label: string
  sceneId: string
  version: number
  graph: LooseGraph
  /** An earlier version of the as-is house, not what the scene id opens on now. */
  historical?: boolean
}

const loose = (graph: SceneGraph) => graph as unknown as LooseGraph

export async function resolveSide(
  operations: SceneOperations,
  baseline: string,
  ref: string,
): Promise<Side> {
  const text = ref.trim()
  const versionMatch = /^v(?:ersion)?[\s:]*(\d+)$/i.exec(text)
  let scene: SceneWithGraph | null
  let label: string
  let historical = false
  if (text.toLowerCase() === 'baseline' || text.toLowerCase() === 'as is' || text === baseline) {
    scene = await operations.loadStoredScene(baseline)
    label = 'As is'
  } else if (versionMatch) {
    scene = await variantsOf(operations).loadVersion(baseline, Number(versionMatch[1]))
    label = `As is, version ${versionMatch[1]}`
    if (!scene) refuse('version_not_found', `The as-is house has no version ${versionMatch[1]}.`)
    historical = scene.version !== (await operations.loadStoredScene(baseline))?.version
  } else {
    const variant = await requireVariant(operations, baseline, text)
    scene = await operations.loadStoredScene(variant.id)
    label = variant.name
  }
  if (!scene) refuse('scene_not_found', `Could not load "${ref}".`)
  return {
    ref: text,
    label,
    sceneId: scene.id,
    version: scene.version,
    graph: loose(scene.graph),
    ...(historical ? { historical } : {}),
  }
}

function variantPayload(variant: VariantMeta) {
  return {
    id: variant.id,
    name: variant.name,
    project: variant.baselineId,
    version: variant.version,
    updatedAt: variant.updatedAt,
    editorUrl: variant.editorUrl ?? `/editor/${variant.id}`,
    differences: variant.counts,
    conflicts: variant.conflicts.map((c) => ({ at: c.at, kind: c.kind, message: c.message })),
  }
}

function answer<T extends Record<string, unknown>>(payload: T) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(payload) }],
    structuredContent: payload,
  }
}

/** Loads a stored scene into the session and makes it the one later tools write to. */
function activate(operations: SceneOperations, scene: SceneWithGraph, asIsUpdate: boolean) {
  operations.loadJSON(scene.graph)
  operations.setActiveScene(scene)
  operations.asIsUpdate = asIsUpdate
}

const anyOutput = z.object({}).passthrough()

export function registerDesignVariantTools(server: McpServer, operations: SceneOperations): void {
  server.registerTool(
    'create_variant',
    {
      title: 'Create design variant',
      description:
        'Start a named design idea ("Dressing room – Sharps fitted") inside a project without touching the as-is house. The variant begins as a copy of `from` and becomes the loaded scene, so every following tool call changes the variant. Only its differences from the as-is house are kept, so later as-is updates flow into it. `from`: "baseline" (default), another variant\'s name or id, or "v<number>" for an earlier version of the as-is house.',
      inputSchema: z.object({
        name: z.string().min(1).max(200),
        from: z.string().min(1).max(200).optional().describe(REF_HELP),
        project: PROJECT,
      }),
      outputSchema: anyOutput,
      annotations: ADDITIVE_TOOL_ANNOTATIONS,
    },
    async ({ name, from, project }) => {
      const variants = variantsOf(operations)
      const baseline = await baselineId(operations, project)
      const text = (from ?? 'baseline').trim()
      const versionMatch = /^v(?:ersion)?[\s:]*(\d+)$/i.exec(text)
      let source: Parameters<VariantStore['createVariant']>[0]['from']
      if (text.toLowerCase() === 'baseline' || text === baseline) source = { kind: 'baseline' }
      else if (versionMatch) source = { kind: 'version', version: Number(versionMatch[1]) }
      else source = { kind: 'variant', id: (await requireVariant(operations, baseline, text)).id }
      let variant: VariantMeta
      try {
        variant = await variants.createVariant({ baselineId: baseline, name, from: source })
      } catch (error) {
        refuse('create_variant_failed', error instanceof Error ? error.message : String(error))
      }
      const scene = await operations.loadStoredScene(variant.id)
      if (scene) activate(operations, scene, false)
      return answer({ ...variantPayload(variant), active: !!scene })
    },
  )

  server.registerTool(
    'list_variants',
    {
      title: 'List design variants',
      description:
        "List a project's as-is baseline and its named variants, with how much each variant adds, changes and removes, whether the baseline is locked, which one is loaded, and any conflicts between a variant and later as-is updates.",
      inputSchema: z.object({ project: PROJECT }),
      outputSchema: anyOutput,
      annotations: READ_ONLY_TOOL_ANNOTATIONS,
    },
    async ({ project }) => {
      const variants = variantsOf(operations)
      const baseline = await baselineId(operations, project)
      const scene = await operations.loadStoredScene(baseline)
      const active = operations.getActiveScene()?.id ?? null
      return answer({
        project: baseline,
        baseline: {
          id: baseline,
          name: scene?.name ?? null,
          version: scene?.version ?? null,
          locked: await variants.isLocked(baseline),
          editorUrl: scene?.editorUrl ?? `/editor/${baseline}`,
        },
        variants: (await variants.listVariants(baseline)).map(variantPayload),
        active,
        asIsUpdate: operations.asIsUpdate,
      })
    },
  )

  server.registerTool(
    'switch_variant',
    {
      title: 'Switch to a variant or the as-is house',
      description:
        'Choose what the following tool calls change: a variant (by name or id) or "baseline", the as-is house. A locked as-is house refuses changes; pass `as_is_update: true` with variant "baseline" ONLY when the person is recording how the real house is now (a room scan, a measurement correction). Design ideas always go in a variant. The as-is-update permission lasts until the next switch_variant or load_scene.',
      inputSchema: z.object({
        variant: z.string().min(1).max(200).describe('"baseline", or a variant\'s name or id.'),
        as_is_update: z.boolean().optional(),
        project: PROJECT,
      }),
      outputSchema: anyOutput,
      annotations: DESTRUCTIVE_TOOL_ANNOTATIONS,
    },
    async ({ variant, as_is_update, project }) => {
      const baseline = await baselineId(operations, project)
      const toBaseline = variant.trim().toLowerCase() === 'baseline' || variant.trim() === baseline
      if (as_is_update && !toBaseline) {
        refuse('invalid_as_is_update', 'as_is_update only applies to variant "baseline".')
      }
      const id = toBaseline ? baseline : (await requireVariant(operations, baseline, variant)).id
      const scene = await operations.loadStoredScene(id)
      if (!scene) refuse('scene_not_found', `Could not load "${variant}".`)
      activate(operations, scene, toBaseline && as_is_update === true)
      const locked = await variantsOf(operations).isLocked(baseline)
      return answer({
        active: scene.id,
        name: scene.name,
        project: baseline,
        isBaseline: toBaseline,
        version: scene.version,
        nodeCount: scene.nodeCount,
        editorUrl: scene.editorUrl ?? `/editor/${scene.id}`,
        baselineLocked: locked,
        asIsUpdate: operations.asIsUpdate,
        writable: !toBaseline || !locked || operations.asIsUpdate,
      })
    },
  )

  server.registerTool(
    'compare',
    {
      title: 'Compare before and after',
      description: `What differs between two states of a project, as a change list: items added, removed, moved (distance in metres and compass direction; north is the plan's top edge) and otherwise changed, with a one-line summary. Each side is ${REF_HELP} \`a\` is "before" (default "baseline"), \`b\` is "after" (default: the loaded variant).`,
      inputSchema: z.object({
        a: z.string().min(1).max(200).optional(),
        b: z.string().min(1).max(200).optional(),
        project: PROJECT,
      }),
      outputSchema: anyOutput,
      annotations: READ_ONLY_TOOL_ANNOTATIONS,
    },
    async ({ a, b, project }) => {
      const baseline = await baselineId(operations, project)
      const activeId = operations.getActiveScene()?.id
      const defaultB = activeId && activeId !== baseline ? activeId : undefined
      if (!b && !defaultB) {
        refuse('compare_needs_b', 'Say what to compare the as-is house with: pass `b`.')
      }
      const before = await resolveSide(operations, baseline, a ?? 'baseline')
      const after = await resolveSide(operations, baseline, (b ?? defaultB) as string)
      const changes = changeList(before.graph, after.graph, diffGraphs(before.graph, after.graph))
      const variant = await variantsOf(operations).getVariant(after.sceneId)
      return answer({
        project: baseline,
        a: {
          ref: before.ref,
          label: before.label,
          sceneId: before.sceneId,
          version: before.version,
        },
        b: { ref: after.ref, label: after.label, sceneId: after.sceneId, version: after.version },
        ...changes,
        conflicts: (variant?.conflicts ?? []).map((c) => ({
          at: c.at,
          kind: c.kind,
          message: c.message,
        })),
        compareUrl: `/compare/${before.sceneId}/${after.sceneId}`,
      })
    },
  )

  for (const locked of [true, false]) {
    server.registerTool(
      locked ? 'lock_baseline' : 'unlock_baseline',
      {
        title: locked ? 'Lock the as-is house' : 'Unlock the as-is house',
        description: locked
          ? 'Protect the as-is house: from now on the editor and every tool refuse to change it unless the write says it is an as-is update (switch_variant with variant "baseline" and as_is_update true). Variants stay editable.'
          : 'Remove the lock on the as-is house so it can be changed like any scene. Do this only when the person asks for it.',
        inputSchema: z.object({ project: PROJECT }),
        outputSchema: anyOutput,
        annotations: DESTRUCTIVE_TOOL_ANNOTATIONS,
      },
      async ({ project }) => {
        const baseline = await baselineId(operations, project)
        await variantsOf(operations).setLocked(baseline, locked)
        return answer({ project: baseline, locked })
      },
    )
  }

  server.registerTool(
    'list_versions',
    {
      title: 'List versions',
      description:
        'The saved versions of the as-is house (or of a variant: pass `of`), newest first, each with its number, name when it has one, time and author. Page back with `before`.',
      inputSchema: z.object({
        of: z.string().min(1).max(200).optional().describe('"baseline" (default) or a variant.'),
        limit: z.number().int().min(1).max(200).optional(),
        before: z.number().int().min(1).optional(),
        project: PROJECT,
      }),
      outputSchema: anyOutput,
      annotations: READ_ONLY_TOOL_ANNOTATIONS,
    },
    async ({ of, limit, before, project }) => {
      const baseline = await baselineId(operations, project)
      const id =
        !of || of.trim().toLowerCase() === 'baseline'
          ? baseline
          : (await requireVariant(operations, baseline, of)).id
      const versions = await variantsOf(operations).listVersions(id, {
        limit: limit ?? 30,
        ...(before !== undefined ? { before } : {}),
      })
      return answer({
        project: baseline,
        sceneId: id,
        versions: versions.map((v) => ({
          version: v.version,
          name: v.name,
          time: v.createdAt,
          author: v.authorId ?? v.authorKind,
          current: v.current,
        })),
      })
    },
  )

  server.registerTool(
    'branch_from_version',
    {
      title: 'Branch a variant from an earlier version',
      description:
        'Make a new variant that looks like an earlier version of the as-is house (see list_versions). The as-is house itself is not changed. The new variant becomes the loaded scene.',
      inputSchema: z.object({
        version: z.number().int().min(1),
        name: z.string().min(1).max(200),
        project: PROJECT,
      }),
      outputSchema: anyOutput,
      annotations: ADDITIVE_TOOL_ANNOTATIONS,
    },
    async ({ version, name, project }) => {
      const baseline = await baselineId(operations, project)
      let variant: VariantMeta
      try {
        variant = await variantsOf(operations).createVariant({
          baselineId: baseline,
          name,
          from: { kind: 'version', version },
        })
      } catch (error) {
        refuse('branch_failed', error instanceof Error ? error.message : String(error))
      }
      const scene = await operations.loadStoredScene(variant.id)
      if (scene) activate(operations, scene, false)
      return answer({ ...variantPayload(variant), fromVersion: version, active: !!scene })
    },
  )

  server.registerTool(
    'restore_version',
    {
      title: 'Restore an earlier version',
      description:
        'Bring back an earlier version of the as-is house (or of a variant: pass `of`) by saving it as a NEW version; nothing is overwritten and the versions in between stay in the history. Only when the person asks. Restoring the as-is house needs `confirm_as_is_update: true` when it is locked.',
      inputSchema: z.object({
        version: z.number().int().min(1),
        of: z.string().min(1).max(200).optional(),
        confirm_as_is_update: z.boolean().optional(),
        project: PROJECT,
      }),
      outputSchema: anyOutput,
      annotations: DESTRUCTIVE_TOOL_ANNOTATIONS,
    },
    async ({ version, of, confirm_as_is_update, project }) => {
      const baseline = await baselineId(operations, project)
      const id =
        !of || of.trim().toLowerCase() === 'baseline'
          ? baseline
          : (await requireVariant(operations, baseline, of)).id
      let meta: Awaited<ReturnType<VariantStore['restoreVersion']>>
      try {
        meta = await variantsOf(operations).restoreVersion(id, version, {
          asIsUpdate: confirm_as_is_update === true,
        })
      } catch (error) {
        refuse('restore_failed', error instanceof Error ? error.message : String(error))
      }
      if (operations.getActiveScene()?.id === id) {
        const scene = await operations.loadStoredScene(id)
        if (scene) activate(operations, scene, operations.asIsUpdate)
      }
      return answer({ sceneId: id, restoredVersion: version, newVersion: meta.version })
    },
  )

  server.registerTool(
    'merge_variant_into_baseline',
    {
      title: 'Make a variant the as-is house',
      description:
        'Write a variant into the as-is house as a new version (the earlier versions stay in the history, and other variants are brought up to it). ONLY when the person explicitly says the idea has been built or should become the as-is house; pass `confirm: true` to say so.',
      inputSchema: z.object({
        variant: z.string().min(1).max(200),
        confirm: z.boolean(),
        project: PROJECT,
      }),
      outputSchema: anyOutput,
      annotations: DESTRUCTIVE_TOOL_ANNOTATIONS,
    },
    async ({ variant, confirm, project }) => {
      if (!confirm) {
        refuse(
          'confirmation_required',
          'Merging changes the as-is house. Ask the person, then pass confirm: true.',
        )
      }
      const baseline = await baselineId(operations, project)
      const target = await requireVariant(operations, baseline, variant)
      const meta = await variantsOf(operations).mergeVariantIntoBaseline(target.id)
      const active = operations.getActiveScene()?.id
      if (active === baseline || active === target.id) {
        const scene = await operations.loadStoredScene(active)
        if (scene) activate(operations, scene, false)
      }
      return answer({ project: baseline, merged: target.name, baselineVersion: meta.version })
    },
  )

  server.registerTool(
    'delete_variant',
    {
      title: 'Delete a design variant',
      description:
        'Delete a variant for good. ONLY when the person asks for it; pass `confirm: true`. The as-is house and other variants are not affected.',
      inputSchema: z.object({
        variant: z.string().min(1).max(200),
        confirm: z.boolean(),
        project: PROJECT,
      }),
      outputSchema: anyOutput,
      annotations: DESTRUCTIVE_TOOL_ANNOTATIONS,
    },
    async ({ variant, confirm, project }) => {
      if (!confirm) {
        refuse(
          'confirmation_required',
          'Deleting a variant cannot be undone. Ask the person, then pass confirm: true.',
        )
      }
      const baseline = await baselineId(operations, project)
      const target = await requireVariant(operations, baseline, variant)
      await operations.deleteStoredScene(target.id)
      if (operations.getActiveScene()?.id === target.id) {
        const scene = await operations.loadStoredScene(baseline)
        if (scene) activate(operations, scene, false)
      }
      return answer({ project: baseline, deleted: target.name })
    },
  )
}
