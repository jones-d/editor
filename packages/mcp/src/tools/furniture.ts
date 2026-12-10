import {
  DEFAULT_COLOURS,
  EXTRA_KEYS,
  EXTRAS_BY_KIND,
  FURNITURE_KINDS,
  type FurnitureExtraKey,
  type FurnitureKind,
  MAX_DIMENSION_CM,
  MIN_DIMENSION_CM,
  PARAMETRIC_FURNITURE_KIND,
  ParametricFurnitureNode,
  parametricFurnitureHeadlessDefinition,
  validateFurnitureParams,
} from '@local/plugin-parametric-furniture/headless'
import type { McpServer } from '@modelcontextprotocol/server'
import { type AnyNodeDefinition, nodeRegistry, registerNode } from '@pascal-app/core'
import type { AnyNode, AnyNodeId } from '@pascal-app/core/schema'
import { z } from 'zod'
import type { SceneOperations } from '../operations'
import {
  ADDITIVE_TOOL_ANNOTATIONS,
  DESTRUCTIVE_TOOL_ANNOTATIONS,
  READ_ONLY_TOOL_ANNOTATIONS,
} from './annotations'
import { ProtocolErrorCode, throwMcpError } from './errors'
import { liveSyncOutput, persistencePayload, publishLiveSceneSnapshot } from './live-sync'

type Vec2 = [number, number]
type Zone = { id: string; name?: string; parentId: string | null; polygon: Vec2[] }
type Level = { id: string; name?: string; level?: number }

/**
 * Make the kind known to this process, so scene validation (verify_scene,
 * save_scene, apply_patch) checks furniture against its own schema instead of
 * rejecting a kind core does not list.
 */
export function ensureFurnitureKindRegistered(): void {
  if (!nodeRegistry.has(PARAMETRIC_FURNITURE_KIND)) {
    registerNode(parametricFurnitureHeadlessDefinition as unknown as AnyNodeDefinition)
  }
}

const dimension = (what: string) =>
  z.number().describe(`${what} in centimetres, ${MIN_DIMENSION_CM} to ${MAX_DIMENSION_CM}.`)

const extrasSchema = z
  .record(z.string(), z.number())
  .describe(
    'Per-kind options, each optional: sofa/armchair arm_width_cm and seat_height_cm; chair seat_height_cm; bed headboard_height_cm (rise above the mattress); wardrobe/sideboard door_count; table/desk top_thickness_cm; shelving shelf_count.',
  )

const paramsInput = {
  name: z.string().min(1).max(120).describe('Label shown on the plan, e.g. "Blue sofa".'),
  kind: z.enum(FURNITURE_KINDS).describe('What to build.'),
  width_cm: dimension('Width (left to right, along x before rotation)'),
  depth_cm: dimension('Depth (back to front, along z before rotation)'),
  height_cm: dimension('Height').describe(
    `Height in centimetres, ${MIN_DIMENSION_CM} to ${MAX_DIMENSION_CM}; a rug may be 0.5 to 10.`,
  ),
  colour: z.string().describe('Hex colour "#rrggbb". Default: a colour that suits the kind.'),
  extras: extrasSchema,
  x_m: z.number().describe('Centre of the footprint on the level plan, metres along x.'),
  z_m: z.number().describe('Centre of the footprint on the level plan, metres along z.'),
  rotation_deg: z
    .number()
    .describe('Turn about the vertical axis in degrees, counter-clockwise seen from above.'),
  elevation_m: z
    .number()
    .describe(
      'Height of the underside above the room floor in metres, 0 or more: 1.4 hangs a wall cupboard, 0.8 stands a TV on a chest. Never changes the size.',
    ),
}

const projectInput = z
  .string()
  .min(1)
  .describe('Project id or name. Default: the project this session has open.')

export const createFurnitureInput = {
  name: paramsInput.name,
  kind: paramsInput.kind,
  width_cm: paramsInput.width_cm,
  depth_cm: paramsInput.depth_cm,
  height_cm: paramsInput.height_cm,
  colour: paramsInput.colour.optional(),
  extras: extrasSchema.optional(),
  project: projectInput.optional(),
  level: z
    .string()
    .min(1)
    .optional()
    .describe("Level id or name. Default: the room's level, else the lowest level."),
  room: z
    .string()
    .min(1)
    .optional()
    .describe('Room (zone) id or name. Without x_m/z_m the piece is centred in it.'),
  x_m: paramsInput.x_m.optional(),
  z_m: paramsInput.z_m.optional(),
  rotation_deg: paramsInput.rotation_deg.optional(),
  elevation_m: paramsInput.elevation_m
    .optional()
    .describe(`${paramsInput.elevation_m.description} Default 0: standing on the floor.`),
}

export const updateFurnitureInput = {
  id: z.string().min(1).describe('Node id from create_furniture or list_furniture.'),
  name: paramsInput.name.optional(),
  kind: paramsInput.kind.optional(),
  width_cm: paramsInput.width_cm.optional(),
  depth_cm: paramsInput.depth_cm.optional(),
  height_cm: paramsInput.height_cm.optional(),
  colour: paramsInput.colour.optional(),
  extras: extrasSchema
    .optional()
    .describe('Options to change; the others keep their values. See create_furniture.'),
  x_m: paramsInput.x_m.optional(),
  z_m: paramsInput.z_m.optional(),
  rotation_deg: paramsInput.rotation_deg.optional(),
  elevation_m: paramsInput.elevation_m.optional(),
  project: projectInput.optional(),
}

export const listFurnitureInput = {
  project: projectInput.optional(),
  room: z.string().min(1).optional().describe('Only pieces standing in this room (id or name).'),
}

const furnitureOutput = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.string(),
  width_cm: z.number(),
  depth_cm: z.number(),
  height_cm: z.number(),
  colour: z.string(),
  extras: z.record(z.string(), z.number()),
  footprint: z.object({
    width_m: z.number(),
    depth_m: z.number(),
    corners: z.array(z.tuple([z.number(), z.number()])),
  }),
  position: z.object({
    x_m: z.number(),
    z_m: z.number(),
    elevation_m: z.number(),
    rotation_deg: z.number(),
    level: z.string().nullable(),
    room: z.string().nullable(),
    room_name: z.string().nullable(),
  }),
})

export const furnitureWriteOutput = {
  ...furnitureOutput.shape,
  warnings: z.array(z.string()).optional(),
  ...liveSyncOutput,
}

export const listFurnitureOutput = {
  project: z.string().nullable(),
  count: z.number(),
  furniture: z.array(furnitureOutput),
}

const round = (value: number) => Math.round(value * 1e4) / 1e4
const sameText = (a: string | undefined, b: string) =>
  a !== undefined && a.trim().toLowerCase() === b.trim().toLowerCase()

function invalid(message: string, data?: unknown): never {
  throwMcpError(ProtocolErrorCode.InvalidParams, message, data)
}

function pointInPolygon([x, z]: Vec2, polygon: Vec2[]): boolean {
  let inside = false
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, zi] = polygon[i] as Vec2
    const [xj, zj] = polygon[j] as Vec2
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside
  }
  return inside
}

function polygonCentre(polygon: Vec2[]): Vec2 {
  let area = 0
  let cx = 0
  let cz = 0
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, zi] = polygon[i] as Vec2
    const [xj, zj] = polygon[j] as Vec2
    const cross = xj * zi - xi * zj
    area += cross
    cx += (xi + xj) * cross
    cz += (zi + zj) * cross
  }
  if (Math.abs(area) < 1e-9) {
    const n = Math.max(polygon.length, 1)
    return [
      polygon.reduce((sum, point) => sum + point[0], 0) / n,
      polygon.reduce((sum, point) => sum + point[1], 0) / n,
    ]
  }
  return [cx / (3 * area), cz / (3 * area)]
}

/** The footprint's four corners on the level plan, turned as the 3D piece is. */
function footprintCorners(node: ParametricFurnitureNode): Vec2[] {
  const [px, , pz] = node.position
  const ry = node.rotation[1] ?? 0
  const cos = Math.cos(ry)
  const sin = Math.sin(ry)
  const hw = node.width_cm / 200
  const hd = node.depth_cm / 200
  return (
    [
      [-hw, -hd],
      [hw, -hd],
      [hw, hd],
      [-hw, hd],
    ] as Vec2[]
  ).map(([lx, lz]) => [round(px + lx * cos + lz * sin), round(pz - lx * sin + lz * cos)])
}

const zonesOf = (operations: SceneOperations) =>
  operations.findNodes({ type: 'zone' }) as unknown as Zone[]
const levelsOf = (operations: SceneOperations) =>
  (operations.findNodes({ type: 'level' }) as unknown as Level[]).sort(
    (a, b) => (a.level ?? 0) - (b.level ?? 0),
  )

function describeFurniture(zones: Zone[], node: ParametricFurnitureNode) {
  const [px, py, pz] = node.position
  const room = zones.find(
    (zone) => zone.parentId === node.parentId && pointInPolygon([px, pz], zone.polygon),
  )
  const extras: Record<string, number> = {}
  for (const key of EXTRA_KEYS) {
    const value = node[key]
    if (value !== undefined) extras[key] = value
  }
  return {
    id: node.id as string,
    name: node.name ?? node.kind,
    kind: node.kind as string,
    width_cm: node.width_cm,
    depth_cm: node.depth_cm,
    height_cm: node.height_cm,
    colour: node.colour,
    extras,
    footprint: {
      width_m: round(node.width_cm / 100),
      depth_m: round(node.depth_cm / 100),
      corners: footprintCorners(node),
    },
    position: {
      x_m: round(px),
      z_m: round(pz),
      elevation_m: round(py),
      rotation_deg: round(((node.rotation[1] ?? 0) * 180) / Math.PI),
      level: node.parentId,
      room: room?.id ?? null,
      room_name: room?.name ?? null,
    },
  }
}

const isActiveProject = (operations: SceneOperations, project: string) => {
  const active = operations.getActiveScene()
  return (
    active !== null &&
    (active.id === project || active.projectId === project || sameText(active.name, project))
  )
}

/** The stored project `project` names (an id or a name). */
async function storedProject(operations: SceneOperations, project: string) {
  const scenes = await operations.listScenes()
  const byId = scenes.filter((scene) => scene.id === project || scene.projectId === project)
  const matches = byId.length > 0 ? byId : scenes.filter((scene) => sameText(scene.name, project))
  if (matches.length === 0) {
    invalid(
      `Project not found: "${project}". Use list_scenes to see the projects, or create_project to make one.`,
    )
  }
  if (matches.length > 1) {
    invalid(
      `${matches.length} projects are named "${project}"; pass the id instead: ${matches.map((scene) => scene.id).join(', ')}.`,
    )
  }
  const stored = await operations.loadStoredScene((matches[0] as { id: string }).id)
  if (!stored) invalid(`Project not found: "${project}".`)
  return stored
}

/** Open `project` in this session, as load_scene does, unless it already is. */
async function openProject(operations: SceneOperations, project: string | undefined) {
  if (project === undefined || isActiveProject(operations, project)) return
  const stored = await storedProject(operations, project)
  operations.loadJSON(stored.graph)
  operations.setActiveScene(stored)
}

function findRoom(all: Zone[], room: string, levelId?: string): Zone {
  const zones = all.filter((zone) => !levelId || zone.parentId === levelId)
  const byId = zones.filter((zone) => zone.id === room)
  const matches = byId.length > 0 ? byId : zones.filter((zone) => sameText(zone.name, room))
  if (matches.length === 0) {
    const known = zones.map((zone) => `"${zone.name ?? zone.id}"`).join(', ') || 'none'
    invalid(`Room not found: "${room}". Rooms${levelId ? ' on that level' : ''}: ${known}.`)
  }
  if (matches.length > 1) {
    invalid(
      `${matches.length} rooms are named "${room}"; pass the id instead: ${matches.map((zone) => zone.id).join(', ')}.`,
    )
  }
  return matches[0] as Zone
}

function findLevel(operations: SceneOperations, level: string): Level {
  const levels = levelsOf(operations)
  const match =
    levels.find((candidate) => candidate.id === level) ??
    levels.find((candidate) => sameText(candidate.name, level))
  if (!match) {
    const known = levels.map((candidate) => candidate.name ?? candidate.id).join(', ') || 'none'
    invalid(`Level not found: "${level}". Levels: ${known}.`)
  }
  return match
}

function assertValid(params: Parameters<typeof validateFurnitureParams>[0]): void {
  const issues = validateFurnitureParams(params)
  if (issues.length > 0) {
    invalid(`Invalid furniture: ${issues.map((issue) => issue.message).join('; ')}.`, { issues })
  }
}

function assertFinite(values: Record<string, number | undefined>): void {
  for (const [field, value] of Object.entries(values)) {
    if (value !== undefined && !Number.isFinite(value)) invalid(`${field} must be a finite number.`)
  }
}

function assertElevation(elevation_m: number | undefined): void {
  assertFinite({ elevation_m })
  if (elevation_m !== undefined && elevation_m < 0) {
    invalid(`elevation_m must be 0 or more (metres above the room floor); got ${elevation_m}.`)
  }
}

function roomWarnings(node: ParametricFurnitureNode, room: Zone | undefined): string[] {
  if (!room) return []
  const outside = footprintCorners(node).some((corner) => !pointInPolygon(corner, room.polygon))
  const inside = pointInPolygon([node.position[0], node.position[2]], room.polygon)
  if (!inside) return [`The piece is centred outside the room "${room.name ?? room.id}".`]
  return outside
    ? [`The footprint reaches past the boundary of the room "${room.name ?? room.id}".`]
    : []
}

function result<T extends Record<string, unknown>>(payload: T) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(payload) }],
    structuredContent: payload,
  }
}

export function registerFurnitureTools(server: McpServer, operations: SceneOperations): void {
  ensureFurnitureKindRegistered()

  server.registerTool(
    'create_furniture',
    {
      title: 'Create furniture',
      description:
        'Add a piece of parametric furniture: simple 3D geometry whose outer bounding box is exactly width_cm × depth_cm × height_cm, drawn on the 2D plan as its footprint with name and size. Returns the node id, footprint and position. Dimensions are centimetres (5 to 600); position is metres on the level plan. elevation_m raises the piece off the room floor (wall cupboard, TV on a chest); default 0. Saved to the project the session has open.',
      inputSchema: z.object(createFurnitureInput),
      outputSchema: z.object(furnitureWriteOutput),
      annotations: ADDITIVE_TOOL_ANNOTATIONS,
    },
    async (input) => {
      const { kind, width_cm, depth_cm, height_cm, colour, extras } = input
      assertValid({ kind, width_cm, depth_cm, height_cm, colour, extras })
      assertFinite({ x_m: input.x_m, z_m: input.z_m, rotation_deg: input.rotation_deg })
      assertElevation(input.elevation_m)
      await openProject(operations, input.project)

      const level = input.level ? findLevel(operations, input.level) : undefined
      const room = input.room ? findRoom(zonesOf(operations), input.room, level?.id) : undefined
      const levelId = level?.id ?? room?.parentId ?? levelsOf(operations)[0]?.id
      if (!levelId) invalid('The scene has no level to stand furniture on; add one with add_level.')

      const centre: Vec2 = room ? polygonCentre(room.polygon) : [0, 0]
      const node = ParametricFurnitureNode.parse({
        name: input.name,
        kind,
        width_cm,
        depth_cm,
        height_cm,
        ...(colour ? { colour: colour.toLowerCase() } : { colour: DEFAULT_COLOURS[kind] }),
        ...extras,
        position: [input.x_m ?? centre[0], input.elevation_m ?? 0, input.z_m ?? centre[1]],
        rotation: [0, ((input.rotation_deg ?? 0) * Math.PI) / 180, 0],
      })
      const id = operations.createNode(node as unknown as AnyNode, levelId as AnyNodeId)
      const created = operations.getNode(id) as unknown as ParametricFurnitureNode
      const warnings = roomWarnings(created, room)
      const persistence = await publishLiveSceneSnapshot(operations, 'create_furniture')
      return result({
        ...describeFurniture(zonesOf(operations), created),
        ...(warnings.length > 0 ? { warnings } : {}),
        ...persistencePayload(persistence),
      })
    },
  )

  server.registerTool(
    'update_furniture',
    {
      title: 'Update furniture',
      description:
        'Change any parameter of a piece made by create_furniture: name, kind, dimensions, colour, per-kind extras, position, elevation_m or rotation. Parameters left out keep their values; the result is validated as a whole. Changing kind drops the extras the new kind does not read.',
      inputSchema: z.object(updateFurnitureInput),
      outputSchema: z.object(furnitureWriteOutput),
      annotations: DESTRUCTIVE_TOOL_ANNOTATIONS,
    },
    async (input) => {
      assertFinite({ x_m: input.x_m, z_m: input.z_m, rotation_deg: input.rotation_deg })
      assertElevation(input.elevation_m)
      await openProject(operations, input.project)
      const current = operations.getNode(
        input.id as AnyNodeId,
      ) as unknown as ParametricFurnitureNode | null
      if (!current) invalid(`Furniture not found: ${input.id}. Use list_furniture to see the ids.`)
      if ((current.type as string) !== PARAMETRIC_FURNITURE_KIND) {
        invalid(`Node ${input.id} is a ${current.type}, not parametric furniture.`)
      }

      const kind: FurnitureKind = input.kind ?? current.kind
      const reads = EXTRAS_BY_KIND[kind] as readonly FurnitureExtraKey[]
      // A changed kind keeps only the stored extras it reads; extras passed in
      // this call are checked as given, so a misplaced one is reported.
      const kept: Record<string, number> = {}
      for (const key of reads) {
        const value = current[key]
        if (value !== undefined) kept[key] = value
      }
      const extras = { ...kept, ...input.extras }
      const next = {
        kind,
        width_cm: input.width_cm ?? current.width_cm,
        depth_cm: input.depth_cm ?? current.depth_cm,
        height_cm: input.height_cm ?? current.height_cm,
        colour: input.colour?.toLowerCase() ?? current.colour,
      }
      assertValid({ ...next, colour: input.colour ?? current.colour, extras })

      const cleared = Object.fromEntries(EXTRA_KEYS.map((key) => [key, undefined]))
      operations.updateNode(
        input.id as AnyNodeId,
        {
          ...cleared,
          ...extras,
          ...next,
          ...(input.name !== undefined ? { name: input.name } : {}),
          position: [
            input.x_m ?? current.position[0],
            input.elevation_m ?? current.position[1],
            input.z_m ?? current.position[2],
          ],
          rotation: [
            current.rotation[0],
            input.rotation_deg !== undefined
              ? (input.rotation_deg * Math.PI) / 180
              : current.rotation[1],
            current.rotation[2],
          ],
        } as unknown as Partial<AnyNode>,
      )
      const updated = operations.getNode(
        input.id as AnyNodeId,
      ) as unknown as ParametricFurnitureNode
      const persistence = await publishLiveSceneSnapshot(operations, 'update_furniture')
      return result({
        ...describeFurniture(zonesOf(operations), updated),
        ...persistencePayload(persistence),
      })
    },
  )

  server.registerTool(
    'list_furniture',
    {
      title: 'List furniture',
      description:
        'List the parametric furniture in the project, optionally only the pieces standing in one room: id, name, kind, dimensions, colour, extras, footprint and position (with elevation_m above the room floor) of each.',
      inputSchema: z.object(listFurnitureInput),
      outputSchema: z.object(listFurnitureOutput),
      annotations: READ_ONLY_TOOL_ANNOTATIONS,
    },
    async ({ project, room }) => {
      // Reads another project from the store without opening it: listing never
      // replaces the scene the session holds.
      const elsewhere =
        project !== undefined && !isActiveProject(operations, project)
          ? await storedProject(operations, project)
          : null
      const nodes = elsewhere
        ? (Object.values(elsewhere.graph.nodes) as unknown as Array<{ type: string }>)
        : null
      const ofType = <T>(type: string) =>
        (nodes
          ? nodes.filter((node) => node.type === type)
          : operations.findNodes({ type: type as AnyNode['type'] })) as unknown as T[]
      const zones = ofType<Zone>('zone')
      const zone = room ? findRoom(zones, room) : undefined
      const furniture = ofType<ParametricFurnitureNode>(PARAMETRIC_FURNITURE_KIND)
        .filter(
          (node) =>
            !zone ||
            (node.parentId === zone.parentId &&
              pointInPolygon([node.position[0], node.position[2]], zone.polygon)),
        )
        .map((node) => describeFurniture(zones, node))
      const active = elsewhere ?? operations.getActiveScene()
      return result({
        project: active ? (active.projectId ?? active.id) : null,
        count: furniture.length,
        furniture,
      })
    },
  )
}
