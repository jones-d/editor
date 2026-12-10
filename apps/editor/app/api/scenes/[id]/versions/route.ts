import type { NextRequest } from 'next/server'
import { z } from 'zod'
import { guardSceneApiRequest, sceneApiJson, sceneApiPreflight } from '@/lib/scene-api-security'
import { getVariantStore, parseVersion, variantApiError } from '@/lib/variants-server'

export const dynamic = 'force-dynamic'

type RouteParams = { params: Promise<{ id: string }> }

const postSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('restore'),
    version: z.number().int().positive(),
    asIsUpdate: z.boolean().optional(),
  }),
  z.object({
    action: z.literal('branch'),
    version: z.number().int().positive(),
    name: z.string().min(1).max(200),
  }),
  z.object({
    action: z.literal('name'),
    version: z.number().int().positive(),
    name: z.string().min(1).max(200),
  }),
])

export function OPTIONS(request: NextRequest) {
  return sceneApiPreflight(request)
}

/** Saved versions of a scene, newest first. `?before=<version>` pages back. */
export async function GET(request: NextRequest, { params }: RouteParams) {
  const guard = guardSceneApiRequest(request)
  if (guard) return guard
  const { id } = await params
  const url = new URL(request.url)
  try {
    const { variants } = await getVariantStore()
    const before = parseVersion(url.searchParams.get('before'))
    const limit = Math.min(200, parseVersion(url.searchParams.get('limit')) ?? 50)
    return sceneApiJson(request, {
      sceneId: id,
      versions: await variants.listVersions(id, { limit, ...(before ? { before } : {}) }),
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
    const body = parsed.data
    if (body.action === 'restore') {
      // A restore is saved as a new version; the versions in between stay in the history.
      const meta = await variants.restoreVersion(id, body.version, {
        asIsUpdate: body.asIsUpdate === true,
      })
      return sceneApiJson(request, { sceneId: meta.id, version: meta.version })
    }
    if (body.action === 'name') {
      await variants.nameVersion(id, body.version, body.name)
      return sceneApiJson(request, { ok: true })
    }
    const baselineId = await variants.baselineOf(id)
    if (!baselineId) return sceneApiJson(request, { error: 'not_found' }, { status: 404 })
    if (baselineId !== id) {
      return sceneApiJson(
        request,
        { error: 'invalid', details: 'Branch from a version of the as-is house.' },
        { status: 400 },
      )
    }
    const variant = await variants.createVariant({
      baselineId,
      name: body.name,
      from: { kind: 'version', version: body.version },
    })
    return sceneApiJson(request, variant, { status: 201 })
  } catch (error) {
    return variantApiError(request, error)
  }
}
