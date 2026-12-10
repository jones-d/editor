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

export type CompareLevel = { id: string; name: string; rooms: { id: string; name: string }[] }

/** The storeys people stand on, lowest first. */
export function levelsOf(graph: LooseGraph): CompareLevel[] {
  const elevation = (node: LooseGraph['nodes'][string]) =>
    (node.metadata as { authorScene?: { elevation?: number } } | undefined)?.authorScene
      ?.elevation ?? 0
  return Object.values(graph.nodes)
    .filter(
      (node) =>
        node.type === 'level' && (node.metadata as { role?: string } | undefined)?.role !== 'roof',
    )
    .sort((a, b) => elevation(a) - elevation(b))
    .map((level) => ({
      id: level.id as string,
      name: (level.name as string) || 'Floor',
      rooms: Object.values(graph.nodes)
        .filter((node) => node.type === 'zone' && node.parentId === level.id)
        .map((node) => ({ id: node.id as string, name: (node.name as string) || 'Room' }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    }))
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
