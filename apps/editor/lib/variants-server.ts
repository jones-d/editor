import type { SceneStore, VariantStore } from '@pascal-app/mcp/storage'
import type { NextResponse } from 'next/server'
import { sceneApiJson } from '@/lib/scene-api-security'
import { getSceneStore } from '@/lib/scene-store-server'

export async function getVariantStore(): Promise<{ store: SceneStore; variants: VariantStore }> {
  const store = await getSceneStore()
  if (!store.variants) throw Object.assign(new Error('variants_unavailable'), { code: 'invalid' })
  return { store, variants: store.variants }
}

const STATUS: Record<string, number> = {
  not_found: 404,
  version_conflict: 409,
  baseline_locked: 423,
  invalid: 400,
  too_large: 413,
}

export function variantApiError(request: Request, error: unknown): NextResponse {
  const code = (error as { code?: string })?.code
  const message = error instanceof Error ? error.message : 'unexpected_error'
  const status = code ? STATUS[code] : undefined
  return sceneApiJson(
    request,
    { error: status ? code : 'internal_error', details: message },
    { status: status ?? 500 },
  )
}

/** Parses "v12" / "12" into a version number; anything else is no version. */
export function parseVersion(raw: string | null): number | undefined {
  if (!raw) return undefined
  const match = /^v?(\d{1,9})$/.exec(raw.trim())
  return match ? Number(match[1]) : undefined
}
