import { type ChangeList, changeList, diffGraphs, type LooseGraph } from '@pascal-app/mcp/storage'
import { getVariantStore } from '@/lib/variants-server'

export type CompareSide = {
  id: string
  version: number | null
  name: string
  /** "As is", the variant's name, or "As is, version N". */
  label: string
  isBaseline: boolean
  graph: LooseGraph
}

export type CompareHighlights = {
  added: string[]
  moved: string[]
  removed: string[]
  /** The storey holding the first change, which the compare view opens on. */
  focusLevelId: string | null
}

function levelOf(graph: LooseGraph, nodeId: string): string | null {
  let node = graph.nodes[nodeId]
  for (let depth = 0; node && depth < 32; depth++) {
    if (node.type === 'level') return node.id as string
    node = typeof node.parentId === 'string' ? graph.nodes[node.parentId] : undefined
  }
  return null
}

export async function loadCompareSide(id: string, version?: number): Promise<CompareSide | null> {
  const { store, variants } = await getVariantStore()
  const baselineId = await variants.baselineOf(id)
  if (!baselineId) return null
  const scene = version ? await variants.loadVersion(id, version) : await store.load(id)
  if (!scene) return null
  const isBaseline = baselineId === id
  const base = isBaseline ? 'As is' : scene.name
  return {
    id,
    version: version ?? null,
    name: scene.name,
    label: version ? `${base}, version ${version}` : base,
    isBaseline,
    graph: scene.graph as unknown as LooseGraph,
  }
}

export function compareGraphs(
  before: LooseGraph,
  after: LooseGraph,
): { changes: ChangeList; highlights: CompareHighlights } {
  const changes = changeList(before, after, diffGraphs(before, after))
  const first = changes.moved[0] ?? changes.added[0] ?? changes.removed[0]
  return {
    changes,
    highlights: {
      focusLevelId: first ? (levelOf(after, first.nodeId) ?? levelOf(before, first.nodeId)) : null,
      added: changes.added.map((entry) => entry.nodeId),
      moved: changes.moved.map((entry) => entry.nodeId),
      removed: changes.removed.map((entry) => entry.nodeId),
    },
  }
}
