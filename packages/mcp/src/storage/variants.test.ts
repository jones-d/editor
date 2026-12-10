import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SceneGraph } from '@pascal-app/core/clone-scene-graph'
import { SqliteSceneStore } from './sqlite-scene-store'
import { SceneBaselineLockedError, type VariantStore } from './types'
import { changeList, type LooseGraph } from './variant-delta'

function house(): LooseGraph {
  return {
    nodes: {
      site: { id: 'site', type: 'site', children: ['level'] },
      level: {
        id: 'level',
        type: 'level',
        name: 'First',
        parentId: 'site',
        children: ['w1', 'w2', 'desk'],
      },
      w1: {
        id: 'w1',
        type: 'parametric-furniture',
        name: 'Wardrobe',
        parentId: 'level',
        position: [0, 0, 0],
        width_cm: 100,
      },
      w2: {
        id: 'w2',
        type: 'parametric-furniture',
        name: 'Wardrobe',
        parentId: 'level',
        position: [1, 0, 0],
        width_cm: 100,
      },
      desk: {
        id: 'desk',
        type: 'parametric-furniture',
        name: 'Desk',
        parentId: 'level',
        position: [3, 0, 3],
        width_cm: 140,
      },
    },
    rootNodeIds: ['site'],
  }
}

const asGraph = (graph: LooseGraph) => graph as unknown as SceneGraph
const loose = (graph: SceneGraph) => JSON.parse(JSON.stringify(graph)) as LooseGraph

describe('design variants', () => {
  let dir: string
  let store: SqliteSceneStore
  let variants: VariantStore

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'pascal-variants-'))
    store = new SqliteSceneStore({ databasePath: join(dir, 'pascal.db') })
    variants = store.variants
    await store.save({ id: 'home', name: 'Home', graph: asGraph(house()) })
  })

  afterEach(() => {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })

  async function editVariant(id: string, edit: (graph: LooseGraph) => void) {
    const scene = await store.load(id)
    if (!scene) throw new Error('missing')
    const graph = loose(scene.graph)
    edit(graph)
    return store.save({
      id,
      name: scene.name,
      graph: asGraph(graph),
      expectedVersion: scene.version,
    })
  }

  function fitWardrobe(graph: LooseGraph) {
    delete graph.nodes.w1
    delete graph.nodes.w2
    graph.nodes.sharps = {
      id: 'sharps',
      type: 'parametric-furniture',
      name: 'Sharps wardrobe',
      parentId: 'level',
      position: [0, 0, 5],
      width_cm: 280,
    }
    ;(graph.nodes.level as { children: string[] }).children = ['desk', 'sharps']
    ;(graph.nodes.desk as { position: number[] }).position = [4.2, 0, 3]
  }

  test('a variant stores only its differences and is hidden from listings', async () => {
    const variant = await variants.createVariant({ baselineId: 'home', name: 'Sharps fitted' })
    expect(variant.counts).toEqual({ added: 0, changed: 0, deleted: 0 })
    await editVariant(variant.id, fitWardrobe)

    const stored = await variants.getVariant(variant.id)
    expect(stored?.counts).toEqual({ added: 1, changed: 1, deleted: 2 })
    expect(Object.keys(stored?.delta.changed.desk?.set ?? {})).toEqual(['position'])
    expect((await store.list()).map((scene) => scene.id)).toEqual(['home'])
    expect((await store.list({ includeVariants: true })).length).toBe(2)
    expect((await store.load(variant.id))?.variantOf).toBe('home')
    // The baseline is untouched.
    expect(Object.keys((await store.load('home'))?.graph.nodes ?? {})).toContain('w1')

    const base = loose((await store.load('home'))!.graph)
    const after = loose((await store.load(variant.id))!.graph)
    expect(changeList(base, after).summary).toBe(
      'Moved: Desk 1.2 m east; Added: Sharps wardrobe 2.8 m; Removed: 2 × Wardrobe',
    )
  })

  test('a baseline update flows into the variant, live, with clashes listed', async () => {
    const variant = await variants.createVariant({ baselineId: 'home', name: 'Sharps fitted' })
    await editVariant(variant.id, fitWardrobe)
    const before = await store.load(variant.id)

    await editVariant('home', (graph) => {
      graph.nodes.chair = {
        id: 'chair',
        type: 'parametric-furniture',
        name: 'Chair',
        parentId: 'level',
        position: [9, 0, 9],
      }
      ;(graph.nodes.level as { children: string[] }).children.push('chair')
      ;(graph.nodes.desk as { position: number[] }).position = [3, 0, 8]
      ;(graph.nodes.w1 as { name: string }).name = 'Old wardrobe'
    })

    const after = await store.load(variant.id)
    expect(after?.version).toBe((before?.version ?? 0) + 1)
    const nodes = loose(after!.graph).nodes
    expect(nodes.chair).toBeDefined()
    expect(nodes.w1).toBeUndefined()
    expect(nodes.sharps).toBeDefined()
    expect(nodes.desk?.position).toEqual([4.2, 0, 3])
    expect((nodes.level as { children: string[] }).children).toEqual(['desk', 'chair', 'sharps'])

    const meta = await variants.getVariant(variant.id)
    expect(meta?.conflicts.map((conflict) => conflict.kind).sort()).toEqual([
      'deleted_node_changed_in_baseline',
      'field_changed_in_both',
    ])
    const events = await store.listSceneEvents(variant.id)
    expect(events.at(-1)?.kind).toBe('baseline_sync')
    await variants.clearConflicts(variant.id)
    expect((await variants.getVariant(variant.id))?.conflicts).toEqual([])
  })

  test('a locked baseline refuses writes unless they say they update the as-is house', async () => {
    await variants.setLocked('home', true)
    const scene = (await store.load('home'))!
    expect(scene.locked).toBe(true)
    const write = { id: 'home', name: 'Home', graph: scene.graph, expectedVersion: scene.version }
    await expect(store.save(write)).rejects.toBeInstanceOf(SceneBaselineLockedError)
    await expect(store.delete('home')).rejects.toBeInstanceOf(SceneBaselineLockedError)
    expect((await store.load('home'))?.version).toBe(scene.version)

    const variant = await variants.createVariant({ baselineId: 'home', name: 'Idea' })
    await editVariant(variant.id, fitWardrobe)
    expect((await store.save({ ...write, asIsUpdate: true })).version).toBe(scene.version + 1)
    await expect(variants.setLocked(variant.id, true)).rejects.toThrow()
    await variants.setLocked('home', false)
    expect((await store.load('home'))?.locked).toBeUndefined()
  })

  test('versions: list, open, branch from one, restore as a new version', async () => {
    await editVariant('home', (graph) => {
      delete graph.nodes.desk
      ;(graph.nodes.level as { children: string[] }).children = ['w1', 'w2']
    })
    await variants.nameVersion('home', 1, 'With desk')
    const versions = await variants.listVersions('home')
    expect(versions.map((v) => [v.version, v.name, v.current])).toEqual([
      [2, null, true],
      [1, 'With desk', false],
    ])
    expect(Object.keys((await variants.loadVersion('home', 1))?.graph.nodes ?? {})).toContain(
      'desk',
    )

    const branch = await variants.createVariant({
      baselineId: 'home',
      name: 'Desk back',
      from: { kind: 'version', version: 1 },
    })
    expect(branch.counts.added).toBe(1)
    const copy = await variants.createVariant({ baselineId: branch.id, name: 'Desk back 2' })
    expect(copy.baselineId).toBe('home')
    expect(copy.counts.added).toBe(1)
    await expect(
      variants.createVariant({ baselineId: 'home', name: 'desk back' }),
    ).rejects.toThrow()

    const restored = await variants.restoreVersion('home', 1)
    expect(restored.version).toBe(3)
    expect((await variants.listVersions('home')).length).toBe(3)
    expect((await variants.listVersions('home'))[0]?.name).toBe('Restored version 1')
    // The branch now matches the baseline again, so it carries no differences.
    expect((await variants.getVariant(branch.id))?.counts.added).toBe(0)
  })

  test('merge writes the variant into the baseline and empties its differences', async () => {
    await variants.setLocked('home', true)
    const variant = await variants.createVariant({ baselineId: 'home', name: 'Sharps fitted' })
    const other = await variants.createVariant({ baselineId: 'home', name: 'Other' })
    await editVariant(variant.id, fitWardrobe)
    const merged = await variants.mergeVariantIntoBaseline(variant.id)
    expect(merged.id).toBe('home')
    expect(Object.keys((await store.load('home'))?.graph.nodes ?? {})).toContain('sharps')
    const meta = await variants.getVariant(variant.id)
    expect(meta?.counts).toEqual({ added: 0, changed: 0, deleted: 0 })
    expect(meta?.conflicts).toEqual([])
    expect(Object.keys((await store.load(other.id))?.graph.nodes ?? {})).toContain('sharps')

    await store.delete(variant.id)
    expect((await variants.listVariants('home')).map((v) => v.name)).toEqual(['Other'])
  })
})
