/**
 * Design variants as differences from a baseline scene.
 *
 * A variant is stored as a `VariantDelta`: the nodes it adds, the fields it changes on baseline
 * nodes, and the baseline nodes it removes. The variant's full graph is always derived as
 * `applyDelta(baseline, delta)`, so a later change to the baseline (a new room scan) reaches every
 * variant. Where the baseline and the variant disagree, the variant's choice wins and the clash is
 * returned as a `VariantConflict` so the caller can list it; nothing is dropped without a record.
 *
 * `children` arrays are not diffed as fields. They follow `parentId`, so a baseline node gaining a
 * child and a variant adding another under the same parent do not collide.
 */

type Json = unknown
export type GraphNode = Record<string, Json> & { id?: string; type?: string; parentId?: string }
export type LooseGraph = { nodes: Record<string, GraphNode> } & Record<string, Json>

export type NodeChange = {
  /** Fields the variant sets, with the variant's value. */
  set: Record<string, Json>
  /** Fields the variant removes. */
  unset: string[]
  /** The baseline's value of every field in `set`/`unset` when the change was recorded. */
  base: Record<string, Json>
}

export type DeletedNode = { type: string; name: string | null; hash: string }

export type VariantDelta = {
  v: 1
  added: Record<string, GraphNode>
  changed: Record<string, NodeChange>
  deleted: Record<string, DeletedNode>
  /** Child order per parent, kept only where it differs from what `parentId` alone would give. */
  order: Record<string, string[]>
  /** Entry-level changes to keyed top-level tables (`collections`, `materials`). */
  tables: Record<string, { set: Record<string, Json>; unset: string[] }>
  /** Whole-value overrides of other top-level keys (`rootNodeIds`, `installedPlugins`). */
  values: Record<string, Json>
}

export type VariantConflictKind =
  | 'field_changed_in_both'
  | 'changed_node_removed_from_baseline'
  | 'deleted_node_changed_in_baseline'
  | 'added_node_parent_missing'
  | 'added_id_exists_in_baseline'
  | 'baseline_node_under_deleted_parent'

export type VariantConflict = {
  kind: VariantConflictKind
  nodeId: string
  nodeName: string | null
  nodeType: string | null
  field?: string
  /** What the baseline now holds. */
  baseline?: Json
  /** What the variant holds (and, unless `dropped`, what the variant's scene shows). */
  variant?: Json
  /** True when the variant's item could not be shown and was set aside (its data is in `variant`). */
  dropped: boolean
  message: string
}

export function emptyDelta(): VariantDelta {
  return { v: 1, added: {}, changed: {}, deleted: {}, order: {}, tables: {}, values: {} }
}

export function isEmptyDelta(delta: VariantDelta): boolean {
  return (
    Object.keys(delta.added).length === 0 &&
    Object.keys(delta.changed).length === 0 &&
    Object.keys(delta.deleted).length === 0 &&
    Object.keys(delta.order).length === 0 &&
    Object.keys(delta.tables).length === 0 &&
    Object.keys(delta.values).length === 0
  )
}

/** JSON with object keys sorted, so equal values give equal strings. */
export function stableStringify(value: Json): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  const record = value as Record<string, Json>
  const parts: string[] = []
  for (const key of Object.keys(record).sort()) {
    if (record[key] === undefined) continue
    parts.push(`${JSON.stringify(key)}:${stableStringify(record[key])}`)
  }
  return `{${parts.join(',')}}`
}

function same(a: Json, b: Json): boolean {
  return a === b || stableStringify(a) === stableStringify(b)
}

function clone<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T)
}

function nodeHash(node: GraphNode): string {
  const { children: _children, ...rest } = node
  return stableStringify(rest)
}

function nodeName(node: GraphNode | undefined): string | null {
  return typeof node?.name === 'string' ? node.name : null
}

function nodeType(node: GraphNode | undefined): string | null {
  return typeof node?.type === 'string' ? node.type : null
}

function isPlainObject(value: Json): value is Record<string, Json> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

/** Child ids per parent as `parentId` gives them, base order first. */
function deriveChildren(
  nodes: Record<string, GraphNode>,
  baseNodes: Record<string, GraphNode>,
): Map<string, string[]> {
  const byParent = new Map<string, string[]>()
  const placed = new Set<string>()
  const put = (parentId: string, id: string) => {
    const list = byParent.get(parentId)
    if (list) list.push(id)
    else byParent.set(parentId, [id])
    placed.add(id)
  }
  for (const [parentId, baseNode] of Object.entries(baseNodes)) {
    if (!nodes[parentId] || !Array.isArray(baseNode.children)) continue
    for (const childId of baseNode.children as Json[]) {
      if (typeof childId !== 'string' || placed.has(childId)) continue
      if (nodes[childId]?.parentId === parentId) put(parentId, childId)
    }
  }
  for (const [id, node] of Object.entries(nodes)) {
    if (placed.has(id)) continue
    if (typeof node.parentId === 'string' && nodes[node.parentId]) put(node.parentId, id)
  }
  return byParent
}

/** What turns `base` into `variant`. */
export function diffGraphs(base: LooseGraph, variant: LooseGraph): VariantDelta {
  const delta = emptyDelta()
  const baseNodes = base.nodes ?? {}
  const variantNodes = variant.nodes ?? {}

  for (const [id, node] of Object.entries(variantNodes)) {
    const baseNode = baseNodes[id]
    if (!baseNode) {
      delta.added[id] = clone(node)
      continue
    }
    const change: NodeChange = { set: {}, unset: [], base: {} }
    for (const key of new Set([...Object.keys(baseNode), ...Object.keys(node)])) {
      if (key === 'children') continue
      const before = baseNode[key]
      const after = node[key]
      if (same(before, after)) continue
      if (after === undefined) change.unset.push(key)
      else change.set[key] = clone(after)
      if (before !== undefined) change.base[key] = clone(before)
    }
    if (Object.keys(change.set).length > 0 || change.unset.length > 0) delta.changed[id] = change
  }
  for (const [id, node] of Object.entries(baseNodes)) {
    if (variantNodes[id]) continue
    delta.deleted[id] = {
      type: nodeType(node) ?? 'node',
      name: nodeName(node),
      hash: nodeHash(node),
    }
  }

  const derived = deriveChildren(variantNodes, baseNodes)
  for (const [id, node] of Object.entries(variantNodes)) {
    if (!Array.isArray(node.children)) continue
    if (!same(node.children, derived.get(id) ?? [])) {
      delta.order[id] = clone(node.children) as string[]
    }
  }

  for (const key of new Set([...Object.keys(base), ...Object.keys(variant)])) {
    if (key === 'nodes') continue
    const before = base[key]
    const after = variant[key]
    if (same(before, after)) continue
    if (isPlainObject(before) && isPlainObject(after)) {
      const table = { set: {} as Record<string, Json>, unset: [] as string[] }
      for (const [entryId, entry] of Object.entries(after)) {
        if (!same(before[entryId], entry)) table.set[entryId] = clone(entry)
      }
      for (const entryId of Object.keys(before)) {
        if (!(entryId in after)) table.unset.push(entryId)
      }
      delta.tables[key] = table
    } else {
      delta.values[key] = after === undefined ? null : clone(after)
    }
  }
  return delta
}

export type ApplyResult = { graph: LooseGraph; conflicts: VariantConflict[] }

/** The variant's full graph: `base` with `delta` laid over it. */
export function applyDelta(base: LooseGraph, delta: VariantDelta): ApplyResult {
  const conflicts: VariantConflict[] = []
  const baseNodes = base.nodes ?? {}
  const nodes: Record<string, GraphNode> = clone(baseNodes)

  for (const [id, record] of Object.entries(delta.deleted)) {
    const baseNode = baseNodes[id]
    if (!baseNode) continue
    if (nodeHash(baseNode) !== record.hash) {
      conflicts.push({
        kind: 'deleted_node_changed_in_baseline',
        nodeId: id,
        nodeName: nodeName(baseNode),
        nodeType: nodeType(baseNode),
        baseline: clone(baseNode),
        dropped: false,
        message: `"${nodeName(baseNode) ?? id}" was changed in the as-is house after this variant removed it. It stays removed in the variant.`,
      })
    }
    delete nodes[id]
  }

  for (const [id, change] of Object.entries(delta.changed)) {
    const node = nodes[id]
    if (!node) {
      if (delta.deleted[id]) continue
      conflicts.push({
        kind: 'changed_node_removed_from_baseline',
        nodeId: id,
        nodeName: null,
        nodeType: null,
        variant: clone(change.set),
        dropped: true,
        message: `An item this variant had changed (${id}) no longer exists in the as-is house, so the change has nothing to apply to.`,
      })
      continue
    }
    for (const key of [...Object.keys(change.set), ...change.unset]) {
      const wanted = change.set[key]
      const current = node[key]
      if (!same(current, change.base[key]) && !same(current, wanted)) {
        conflicts.push({
          kind: 'field_changed_in_both',
          nodeId: id,
          nodeName: nodeName(node),
          nodeType: nodeType(node),
          field: key,
          baseline: clone(current),
          variant: clone(wanted),
          dropped: false,
          message: `"${nodeName(node) ?? id}": ${key} changed in both the as-is house and this variant. The variant keeps its own value.`,
        })
      }
      if (wanted === undefined) delete node[key]
      else node[key] = clone(wanted)
    }
  }

  for (const [id, added] of Object.entries(delta.added)) {
    if (baseNodes[id] && !delta.deleted[id] && nodeHash(baseNodes[id]) !== nodeHash(added)) {
      conflicts.push({
        kind: 'added_id_exists_in_baseline',
        nodeId: id,
        nodeName: nodeName(added),
        nodeType: nodeType(added),
        baseline: clone(baseNodes[id]),
        variant: clone(added),
        dropped: false,
        message: `"${nodeName(added) ?? id}" now also exists in the as-is house. The variant keeps its own copy.`,
      })
    }
    nodes[id] = clone(added)
  }

  // An item whose parent is gone cannot be shown. Walk until stable: removing one may orphan more.
  let removed = true
  while (removed) {
    removed = false
    for (const [id, node] of Object.entries(nodes)) {
      if (typeof node.parentId !== 'string' || nodes[node.parentId]) continue
      const fromVariant = !!delta.added[id]
      conflicts.push({
        kind: fromVariant ? 'added_node_parent_missing' : 'baseline_node_under_deleted_parent',
        nodeId: id,
        nodeName: nodeName(node),
        nodeType: nodeType(node),
        ...(fromVariant ? { variant: clone(node) } : { baseline: clone(node) }),
        dropped: true,
        message: fromVariant
          ? `"${nodeName(node) ?? id}" was added by this variant inside something that no longer exists in the as-is house, so it cannot be shown.`
          : `"${nodeName(node) ?? id}" was added to the as-is house inside something this variant removed, so it is not shown in the variant.`,
      })
      delete nodes[id]
      removed = true
    }
  }

  const derived = deriveChildren(nodes, baseNodes)
  for (const [id, node] of Object.entries(nodes)) {
    const kids = derived.get(id) ?? []
    if (!Array.isArray(node.children) && kids.length === 0) continue
    const wanted = delta.order[id]
    if (wanted) {
      const present = new Set(kids)
      const ordered = wanted.filter((childId) => present.has(childId))
      const listed = new Set(ordered)
      node.children = [...ordered, ...kids.filter((childId) => !listed.has(childId))]
    } else {
      node.children = kids
    }
  }

  const graph: LooseGraph = { ...clone({ ...base, nodes: undefined }), nodes }
  for (const [key, table] of Object.entries(delta.tables)) {
    const current = isPlainObject(graph[key]) ? { ...(graph[key] as Record<string, Json>) } : {}
    for (const entryId of table.unset) delete current[entryId]
    for (const [entryId, entry] of Object.entries(table.set)) current[entryId] = clone(entry)
    graph[key] = current
  }
  for (const [key, value] of Object.entries(delta.values)) {
    // `null` records a key the variant does not have; the scene format has no null values.
    if (value === null) delete graph[key]
    else graph[key] = clone(value)
  }

  // References to nodes that are not in the variant would break the scene; drop them. A root the
  // as-is house gained after the variant listed its own roots is still a root here.
  const roots = graph.rootNodeIds
  if (Array.isArray(roots)) {
    const baseRoots = Array.isArray(base.rootNodeIds) ? base.rootNodeIds : []
    graph.rootNodeIds = [...new Set([...roots, ...baseRoots])].filter(
      (id) => typeof id === 'string' && !!nodes[id],
    )
  }
  if (isPlainObject(graph.collections)) {
    for (const entry of Object.values(graph.collections)) {
      if (isPlainObject(entry) && Array.isArray(entry.nodeIds)) {
        entry.nodeIds = entry.nodeIds.filter((id) => typeof id === 'string' && !!nodes[id])
      }
    }
  }
  return { graph, conflicts }
}

// ---------------------------------------------------------------------------------------------
// Change list: the delta as a person would say it.
// ---------------------------------------------------------------------------------------------

export type ChangeKind = 'added' | 'removed' | 'moved' | 'changed'

export type ChangeEntry = {
  kind: ChangeKind
  nodeId: string
  type: string
  name: string
  /** Level or room the item sits in, when it can be told. */
  location: string | null
  /** `moved`: metres travelled, compass heading, and the old and new positions. */
  distance_m?: number
  direction?: string
  rotated_deg?: number
  raised_m?: number
  from?: Json
  to?: Json
  /** `changed`: the fields that differ, old and new. */
  fields?: Array<{ field: string; from: Json; to: Json }>
  /** Largest plan dimension in metres, when the node states a size. */
  size_m?: number
  text: string
}

export type ChangeList = {
  added: ChangeEntry[]
  removed: ChangeEntry[]
  moved: ChangeEntry[]
  changed: ChangeEntry[]
  counts: Record<ChangeKind, number>
  summary: string
}

const PLACEMENT_FIELDS = new Set(['position', 'rotation', 'parentId', 'start', 'end'])
/** Structural bookkeeping a person would not call a change to the item. */
const QUIET_FIELDS = new Set(['children', 'metadata', 'boundaryWallIds', 'zoneIds', 'openingIds'])
const COMPASS = [
  'east',
  'south-east',
  'south',
  'south-west',
  'west',
  'north-west',
  'north',
  'north-east',
]

function vec(value: Json): number[] | null {
  return Array.isArray(value) && value.every((n) => typeof n === 'number')
    ? (value as number[])
    : null
}

function round(value: number, places = 2): number {
  const factor = 10 ** places
  return Math.round(value * factor) / factor
}

/** Plan heading of a move, in a frame where +x is east and -z is north (Pascal's plan view). */
export function compassDirection(dx: number, dz: number): string {
  const angle = Math.atan2(dz, dx)
  const index = ((Math.round(angle / (Math.PI / 4)) % 8) + 8) % 8
  return COMPASS[index] as string
}

function sizeMetres(node: GraphNode): number | undefined {
  const cm = [node.width_cm, node.depth_cm].filter((n): n is number => typeof n === 'number')
  if (cm.length > 0) return round(Math.max(...cm) / 100)
  const dims = vec(node.dimensions) ?? vec(node.size)
  if (dims && dims.length >= 2)
    return round(Math.max(dims[0] as number, dims[dims.length - 1] as number))
  const start = vec(node.start)
  const end = vec(node.end)
  if (start && end && start.length >= 2 && end.length >= 2) {
    return round(
      Math.hypot(
        (end[0] as number) - (start[0] as number),
        (end[1] as number) - (start[1] as number),
      ),
    )
  }
  return undefined
}

function locationOf(node: GraphNode, nodes: Record<string, GraphNode>): string | null {
  let current: GraphNode | undefined = node
  for (let depth = 0; depth < 8 && current; depth++) {
    const parent: GraphNode | undefined =
      typeof current.parentId === 'string' ? nodes[current.parentId] : undefined
    if (!parent) return null
    if (parent.type === 'level' || parent.type === 'zone') return nodeName(parent) ?? parent.type
    current = parent
  }
  return null
}

function label(node: GraphNode, id: string): string {
  return nodeName(node) ?? `${nodeType(node) ?? 'item'} ${id}`
}

function metres(value: number): string {
  return `${round(value, value < 10 ? 2 : 1)} m`
}

function summarise(
  kindLabel: string,
  entries: ChangeEntry[],
  describe: (e: ChangeEntry) => string,
): string | null {
  if (entries.length === 0) return null
  const groups = new Map<string, number>()
  for (const entry of entries) {
    const text = describe(entry)
    groups.set(text, (groups.get(text) ?? 0) + 1)
  }
  const parts = [...groups.entries()].map(([text, count]) =>
    count > 1 ? `${count} × ${text}` : text,
  )
  const shown = parts.slice(0, 8)
  if (parts.length > shown.length) shown.push(`and ${parts.length - shown.length} more`)
  return `${kindLabel}: ${shown.join(', ')}`
}

/** The differences between two graphs as a change list, `a` being "before" and `b` "after". */
export function changeList(
  a: LooseGraph,
  b: LooseGraph,
  delta: VariantDelta = diffGraphs(a, b),
): ChangeList {
  const added: ChangeEntry[] = []
  const removed: ChangeEntry[] = []
  const moved: ChangeEntry[] = []
  const changed: ChangeEntry[] = []

  // A deleted parent takes its children with it; report the parent only.
  const nestedUnder = (
    id: string,
    nodes: Record<string, GraphNode>,
    set: Record<string, unknown>,
  ) => {
    const parentId = nodes[id]?.parentId
    return typeof parentId === 'string' && parentId in set
  }

  for (const [id, node] of Object.entries(delta.added)) {
    if (nestedUnder(id, b.nodes, delta.added)) continue
    const size = sizeMetres(node)
    const name = label(node, id)
    added.push({
      kind: 'added',
      nodeId: id,
      type: nodeType(node) ?? 'node',
      name,
      location: locationOf(node, b.nodes),
      ...(size !== undefined ? { size_m: size } : {}),
      to: node.position ?? null,
      text: size !== undefined ? `${name} ${metres(size)}` : name,
    })
  }

  for (const id of Object.keys(delta.deleted)) {
    if (nestedUnder(id, a.nodes, delta.deleted)) continue
    const node = a.nodes[id] ?? {}
    const name = label(node, id)
    const size = sizeMetres(node)
    removed.push({
      kind: 'removed',
      nodeId: id,
      type: nodeType(node) ?? 'node',
      name,
      location: locationOf(node, a.nodes),
      ...(size !== undefined ? { size_m: size } : {}),
      from: node.position ?? null,
      text: name,
    })
  }

  for (const [id, change] of Object.entries(delta.changed)) {
    const before = a.nodes[id] ?? {}
    const after = b.nodes[id] ?? {}
    const keys = [...Object.keys(change.set), ...change.unset].filter(
      (key) => !QUIET_FIELDS.has(key),
    )
    if (keys.length === 0) continue
    const name = label(after, id)
    const base = {
      nodeId: id,
      type: nodeType(after) ?? 'node',
      name,
      location: locationOf(after, b.nodes),
    }
    const placement = keys.filter((key) => PLACEMENT_FIELDS.has(key))
    const other = keys.filter((key) => !PLACEMENT_FIELDS.has(key))

    if (placement.length > 0) {
      const from = vec(before.position)
      const to = vec(after.position)
      const entry: ChangeEntry = { kind: 'moved', ...base, text: name }
      const bits: string[] = []
      if (from && to && from.length >= 3 && to.length >= 3) {
        const dx = (to[0] as number) - (from[0] as number)
        const dy = (to[1] as number) - (from[1] as number)
        const dz = (to[2] as number) - (from[2] as number)
        const planar = Math.hypot(dx, dz)
        entry.from = from
        entry.to = to
        if (planar >= 0.005) {
          entry.distance_m = round(planar)
          entry.direction = compassDirection(dx, dz)
          bits.push(`${metres(planar)} ${entry.direction}`)
        }
        if (Math.abs(dy) >= 0.005) {
          entry.raised_m = round(dy)
          bits.push(dy > 0 ? `raised ${metres(dy)}` : `lowered ${metres(-dy)}`)
        }
      } else if (placement.includes('start') || placement.includes('end')) {
        entry.from = { start: before.start ?? null, end: before.end ?? null }
        entry.to = { start: after.start ?? null, end: after.end ?? null }
        bits.push('repositioned')
      }
      const rotBefore = vec(before.rotation)
      const rotAfter = vec(after.rotation)
      if (rotBefore && rotAfter && !same(rotBefore, rotAfter)) {
        const turn = (((rotAfter[1] ?? 0) - (rotBefore[1] ?? 0)) * 180) / Math.PI
        const normalised = ((((turn + 180) % 360) + 360) % 360) - 180
        if (Math.abs(normalised) >= 0.5) {
          entry.rotated_deg = round(normalised, 0)
          bits.push(`turned ${Math.abs(entry.rotated_deg)}°`)
        }
      }
      if (placement.includes('parentId') && !same(before.parentId, after.parentId)) {
        const where = locationOf(after, b.nodes)
        bits.push(where ? `to ${where}` : 'to another level')
      }
      entry.text = bits.length > 0 ? `${name} ${bits.join(', ')}` : name
      if (bits.length > 0) moved.push(entry)
    }

    if (other.length > 0) {
      const fields = other.map((field) => ({
        field,
        from: before[field] ?? null,
        to: after[field] ?? null,
      }))
      const shown = fields
        .slice(0, 3)
        .map((f) => `${f.field} ${shortValue(f.from)} → ${shortValue(f.to)}`)
        .join(', ')
      changed.push({
        kind: 'changed',
        ...base,
        fields,
        text: `${name} (${shown}${fields.length > 3 ? ', …' : ''})`,
      })
    }
  }

  const byName = (x: ChangeEntry, y: ChangeEntry) => x.name.localeCompare(y.name)
  added.sort(byName)
  removed.sort(byName)
  moved.sort(byName)
  changed.sort(byName)

  const parts = [
    summarise('Moved', moved, (e) => e.text),
    summarise('Added', added, (e) => e.text),
    summarise('Removed', removed, (e) => e.text),
    summarise('Changed', changed, (e) => e.text),
  ].filter((part): part is string => part !== null)

  return {
    added,
    removed,
    moved,
    changed,
    counts: {
      added: added.length,
      removed: removed.length,
      moved: moved.length,
      changed: changed.length,
    },
    summary: parts.length > 0 ? parts.join('; ') : 'No differences',
  }
}

function shortValue(value: Json): string {
  if (value === null || value === undefined) return 'none'
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  return text.length > 24 ? `${text.slice(0, 23)}…` : text
}
