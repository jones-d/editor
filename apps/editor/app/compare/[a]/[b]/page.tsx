import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { CompareView } from '@/components/compare-view'
import { compareGraphs, levelsOf, loadCompareSide } from '@/lib/compare-server'
import { getVariantStore, parseVersion } from '@/lib/variants-server'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = { title: 'Before / after · Pascal', robots: { index: false } }

const ID = /^[A-Za-z0-9_-]{1,64}$/

/** Before (`a`) and after (`b`) side by side. `?av=` and `?bv=` pick an earlier version of either. */
export default async function ComparePage({
  params,
  searchParams,
}: {
  params: Promise<{ a: string; b: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const [{ a, b }, { av, bv }] = await Promise.all([params, searchParams])
  if (!ID.test(a) || !ID.test(b)) notFound()
  const [before, after] = await Promise.all([
    loadCompareSide(a, parseVersion(typeof av === 'string' ? av : null)),
    loadCompareSide(b, parseVersion(typeof bv === 'string' ? bv : null)),
  ])
  if (!before || !after) notFound()
  const { changes, highlights } = compareGraphs(before.graph, after.graph)
  const { variants } = await getVariantStore()
  const variant = await variants.getVariant(after.id)
  return (
    <CompareView
      after={{ id: after.id, version: after.version, label: after.label }}
      before={{ id: before.id, version: before.version, label: before.label }}
      changes={changes}
      conflicts={(variant?.conflicts ?? []).map((conflict) => conflict.message)}
      editHref={after.isBaseline ? `/project/${after.id}` : `/project/${after.id}?edit=1`}
      highlights={highlights}
      levels={levelsOf(after.graph)}
    />
  )
}
