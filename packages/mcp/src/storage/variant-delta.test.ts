import { expect, test } from 'bun:test'
import { applyDelta, diffGraphs, type LooseGraph } from './variant-delta'

const node = (id: string) => ({ id, type: 'level', parentId: null, children: [] })

test('a key the variant lacks is left out, not set to null', () => {
  const base = { nodes: { a: node('a') }, rootNodeIds: ['a'], materials: {} } as LooseGraph
  const variant = { nodes: { a: node('a') }, rootNodeIds: ['a'] } as LooseGraph
  const { graph } = applyDelta(base, diffGraphs(base, variant))
  expect('materials' in graph).toBe(false)
})

test('a root added to the as-is house later is still a root of the variant', () => {
  const base = { nodes: { a: node('a') }, rootNodeIds: ['a'] } as LooseGraph
  const variant = { nodes: { a: node('a'), b: node('b') }, rootNodeIds: ['a', 'b'] } as LooseGraph
  const delta = diffGraphs(base, variant)
  const grown = { nodes: { a: node('a'), c: node('c') }, rootNodeIds: ['a', 'c'] } as LooseGraph
  expect(applyDelta(grown, delta).graph.rootNodeIds).toEqual(['a', 'b', 'c'])
})
