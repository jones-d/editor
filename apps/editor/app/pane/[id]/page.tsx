import type { SceneGraph } from '@pascal-app/editor'
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { ComparePane } from '@/components/compare-pane'
import { loadCompareSide } from '@/lib/compare-server'
import { parseVersion } from '@/lib/variants-server'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = { robots: { index: false } }

/**
 * A read-only view of a scene, or of one of its saved versions with `?v=<n>`. The compare page
 * frames two of these; the history panel opens one on its own.
 */
export default async function PanePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const [{ id }, { v, role }] = await Promise.all([params, searchParams])
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) notFound()
  const side = await loadCompareSide(id, parseVersion(typeof v === 'string' ? v : null))
  if (!side) notFound()
  return (
    <ComparePane
      graph={side.graph as unknown as SceneGraph}
      id={`${id}@${side.version ?? 'latest'}`}
      role={role === 'before' ? 'before' : 'after'}
    />
  )
}
