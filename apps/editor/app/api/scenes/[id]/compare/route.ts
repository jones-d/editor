import type { NextRequest } from 'next/server'
import { compareGraphs, loadCompareSide } from '@/lib/compare-server'
import { guardSceneApiRequest, sceneApiJson, sceneApiPreflight } from '@/lib/scene-api-security'
import { getVariantStore, parseVersion, variantApiError } from '@/lib/variants-server'

export const dynamic = 'force-dynamic'

type RouteParams = { params: Promise<{ id: string }> }

export function OPTIONS(request: NextRequest) {
  return sceneApiPreflight(request)
}

/**
 * The change list from scene `id` ("before") to `?with=<id>` ("after"). `?v=` and `?wv=` pick an
 * earlier version of either side.
 */
export async function GET(request: NextRequest, { params }: RouteParams) {
  const guard = guardSceneApiRequest(request)
  if (guard) return guard
  const { id } = await params
  const url = new URL(request.url)
  const other = url.searchParams.get('with') ?? id
  try {
    const before = await loadCompareSide(id, parseVersion(url.searchParams.get('v')))
    const after = await loadCompareSide(other, parseVersion(url.searchParams.get('wv')))
    if (!before || !after) return sceneApiJson(request, { error: 'not_found' }, { status: 404 })
    const { changes, highlights } = compareGraphs(before.graph, after.graph)
    const { variants } = await getVariantStore()
    const variant = await variants.getVariant(after.id)
    return sceneApiJson(request, {
      a: { id: before.id, version: before.version, label: before.label },
      b: { id: after.id, version: after.version, label: after.label },
      ...changes,
      highlights,
      conflicts: variant?.conflicts ?? [],
    })
  } catch (error) {
    return variantApiError(request, error)
  }
}
