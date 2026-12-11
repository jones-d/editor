import type { NextRequest } from 'next/server'
import { z } from 'zod'
import { guardSceneApiRequest, sceneApiJson, sceneApiPreflight } from '@/lib/scene-api-security'
import { getVariantStore, variantApiError } from '@/lib/variants-server'

export const dynamic = 'force-dynamic'

type RouteParams = { params: Promise<{ id: string }> }

const postSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('create'),
    name: z.string().min(1).max(200),
    /** A variant id to copy, or a baseline version number to branch from. */
    fromVariant: z.string().min(1).max(64).optional(),
    fromVersion: z.number().int().positive().optional(),
  }),
  z.object({ action: z.literal('merge'), variantId: z.string().min(1).max(64) }),
  z.object({ action: z.literal('lock') }),
  z.object({ action: z.literal('unlock') }),
  z.object({ action: z.literal('clear_conflicts'), variantId: z.string().min(1).max(64) }),
])

export function OPTIONS(request: NextRequest) {
  return sceneApiPreflight(request)
}

/** The project a scene belongs to: its as-is baseline, its variants, and which of them `id` is. */
export async function GET(request: NextRequest, { params }: RouteParams) {
  const guard = guardSceneApiRequest(request)
  if (guard) return guard
  const { id } = await params
  try {
    const { store, variants } = await getVariantStore()
    const baselineId = await variants.baselineOf(id)
    if (!baselineId) return sceneApiJson(request, { error: 'not_found' }, { status: 404 })
    const baseline = await store.load(baselineId)
    return sceneApiJson(request, {
      current: id,
      baseline: {
        id: baselineId,
        name: baseline?.name ?? baselineId,
        version: baseline?.version ?? 0,
        locked: await variants.isLocked(baselineId),
      },
      variants: await variants.listVariants(baselineId),
    })
  } catch (error) {
    return variantApiError(request, error)
  }
}

export async function POST(request: NextRequest, { params }: RouteParams) {
  const guard = guardSceneApiRequest(request)
  if (guard) return guard
  const { id } = await params
  const parsed = postSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) {
    return sceneApiJson(
      request,
      { error: 'invalid_request', details: parsed.error.issues },
      { status: 400 },
    )
  }
  try {
    const { variants } = await getVariantStore()
    const baselineId = await variants.baselineOf(id)
    if (!baselineId) return sceneApiJson(request, { error: 'not_found' }, { status: 404 })
    const body = parsed.data
    switch (body.action) {
      case 'create': {
        const variant = await variants.createVariant({
          baselineId,
          name: body.name,
          from: body.fromVersion
            ? { kind: 'version', version: body.fromVersion }
            : body.fromVariant
              ? { kind: 'variant', id: body.fromVariant }
              : { kind: 'baseline' },
        })
        return sceneApiJson(request, variant, { status: 201 })
      }
      case 'merge': {
        const variant = await variants.getVariant(body.variantId)
        if (!variant || variant.baselineId !== baselineId) {
          return sceneApiJson(request, { error: 'not_found' }, { status: 404 })
        }
        const meta = await variants.mergeVariantIntoBaseline(body.variantId)
        return sceneApiJson(request, { baselineId, version: meta.version })
      }
      case 'lock':
      case 'unlock':
        await variants.setLocked(baselineId, body.action === 'lock')
        return sceneApiJson(request, { baselineId, locked: body.action === 'lock' })
      case 'clear_conflicts': {
        const variant = await variants.getVariant(body.variantId)
        if (!variant || variant.baselineId !== baselineId) {
          return sceneApiJson(request, { error: 'not_found' }, { status: 404 })
        }
        await variants.clearConflicts(body.variantId)
        return sceneApiJson(request, { ok: true })
      }
    }
  } catch (error) {
    return variantApiError(request, error)
  }
}
