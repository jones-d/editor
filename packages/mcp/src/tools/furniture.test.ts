import { beforeEach, describe, expect, test } from 'bun:test'
import { Client } from '@modelcontextprotocol/client'
import { InMemoryTransport, McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import type { SceneOperations } from '../operations'
import {
  createFurnitureInput,
  listFurnitureInput,
  registerFurnitureTools,
  updateFurnitureInput,
} from './furniture'
import { createTestSceneOperations, type InMemorySceneStore } from './scene-lifecycle/test-utils'
import { registerSetZone } from './set-zone'

type Piece = {
  id: string
  name: string
  kind: string
  width_cm: number
  extras: Record<string, number>
  footprint: { width_m: number; depth_m: number; corners: Array<[number, number]> }
  position: {
    x_m: number
    z_m: number
    elevation_m: number
    rotation_deg: number
    level: string
    room: string | null
    room_name: string | null
  }
  warnings?: string[]
  persistence?: { status: string }
}

const sofa = { name: 'Blue sofa', kind: 'sofa', width_cm: 220, depth_cm: 95, height_cm: 85 }

describe('furniture tools', () => {
  let client: Client
  let operations: SceneOperations
  let store: InMemorySceneStore
  let roomId: string

  async function call(name: string, args: Record<string, unknown>) {
    const res = await client.callTool({ name, arguments: args })
    const text = (res.content as Array<{ text: string }>)[0]?.text ?? ''
    return { isError: res.isError === true, text, data: res.isError ? null : JSON.parse(text) }
  }
  const ok = async <T>(name: string, args: Record<string, unknown>) => {
    const res = await call(name, args)
    expect(res.isError).toBe(false)
    return res.data as T
  }
  const refused = async (name: string, args: Record<string, unknown>) => {
    try {
      const res = await call(name, args)
      expect(res.isError).toBe(true)
      return res.text
    } catch (err) {
      return (err as Error).message
    }
  }

  beforeEach(async () => {
    const made = createTestSceneOperations()
    operations = made.operations
    store = made.store
    made.bridge.setScene({}, [])
    made.bridge.loadDefault()
    const server = new McpServer({ name: 'test', version: '0.0.0' })
    registerSetZone(server, operations)
    registerFurnitureTools(server, operations)
    const [srvT, cliT] = InMemoryTransport.createLinkedPair()
    client = new Client({ name: 'test-client', version: '0.0.0' })
    await Promise.all([server.connect(srvT), client.connect(cliT)])
    const level = operations.findNodes({ type: 'level' })[0]!
    const zone = await ok<{ zoneId: string }>('set_zone', {
      levelId: level.id,
      label: 'Living room',
      polygon: [
        [0, 0],
        [5, 0],
        [5, 4],
        [0, 4],
      ],
    })
    roomId = zone.zoneId
  })

  test('the tools are listed with their schemas', async () => {
    const { tools } = await client.listTools()
    const byName = new Map(tools.map((tool) => [tool.name, tool]))
    const create = byName.get('create_furniture')?.inputSchema as {
      required: string[]
      properties: Record<string, { enum?: string[] }>
    }
    expect([...create.required].sort()).toEqual([
      'depth_cm',
      'height_cm',
      'kind',
      'name',
      'width_cm',
    ])
    expect(Object.keys(create.properties).sort()).toEqual(Object.keys(createFurnitureInput).sort())
    expect(create.properties.kind?.enum).toEqual([
      'box',
      'sofa',
      'armchair',
      'bed',
      'wardrobe',
      'chest',
      'sideboard',
      'table',
      'desk',
      'chair',
      'shelving',
      'rug',
    ])
    const update = byName.get('update_furniture')?.inputSchema as { required: string[] }
    expect(update.required).toEqual(['id'])
    expect(
      (byName.get('list_furniture')?.inputSchema as { required?: string[] } | undefined)
        ?.required ?? [],
    ).toEqual([])
    expect(Object.keys(z.object(updateFurnitureInput).shape)).toContain('extras')
    expect(Object.keys(listFurnitureInput)).toEqual(['project', 'room'])
  })

  test('create_furniture centres the piece in the room and returns id, footprint and position', async () => {
    const piece = await ok<Piece>('create_furniture', { ...sofa, room: 'living room' })
    expect(piece.id).toMatch(/^pfurn_/)
    expect(piece.footprint).toEqual({
      width_m: 2.2,
      depth_m: 0.95,
      corners: [
        [1.4, 1.525],
        [3.6, 1.525],
        [3.6, 2.475],
        [1.4, 2.475],
      ],
    })
    expect(piece.position).toMatchObject({
      x_m: 2.5,
      z_m: 2,
      rotation_deg: 0,
      room: roomId,
      room_name: 'Living room',
    })
    expect(piece.warnings).toBeUndefined()
    const node = operations.getNode(piece.id as never) as unknown as Record<string, unknown>
    expect(node).toMatchObject({ type: 'parametric-furniture', kind: 'sofa', width_cm: 220 })
    expect(node.parentId).toBe(piece.position.level)
    expect(operations.validateScene().valid).toBe(true)
  })

  test('create_furniture places, turns and takes extras', async () => {
    const piece = await ok<Piece>('create_furniture', {
      ...sofa,
      colour: '#AABBCC',
      extras: { arm_width_cm: 20, seat_height_cm: 42 },
      x_m: 1,
      z_m: 3,
      rotation_deg: 90,
    })
    expect(piece.extras).toEqual({ arm_width_cm: 20, seat_height_cm: 42 })
    expect(piece.position).toMatchObject({ x_m: 1, z_m: 3, rotation_deg: 90, room: roomId })
    const xs = piece.footprint.corners.map((corner) => corner[0])
    const zs = piece.footprint.corners.map((corner) => corner[1])
    expect([Math.min(...xs), Math.max(...xs)]).toEqual([0.525, 1.475])
    expect([Math.min(...zs), Math.max(...zs)]).toEqual([1.9, 4.1])
    expect((operations.getNode(piece.id as never) as unknown as { colour: string }).colour).toBe(
      '#aabbcc',
    )
  })

  test('elevation_m raises a piece off the floor as position Y and never rescales it', async () => {
    const floor = await ok<Piece>('create_furniture', { ...sofa, room: roomId })
    expect(floor.position.elevation_m).toBe(0)

    const cupboard = {
      name: 'Wall cupboard',
      kind: 'box',
      width_cm: 80,
      depth_cm: 35,
      height_cm: 70,
    }
    const piece = await ok<Piece>('create_furniture', {
      ...cupboard,
      room: roomId,
      x_m: 1,
      z_m: 1,
      elevation_m: 1.4,
    })
    expect(piece.position).toMatchObject({ x_m: 1, z_m: 1, elevation_m: 1.4 })
    const stored = () =>
      operations.getNode(piece.id as never) as unknown as {
        position: [number, number, number]
        width_cm: number
        depth_cm: number
        height_cm: number
      }
    expect(stored().position).toEqual([1, 1.4, 1])
    expect(stored()).toMatchObject({ width_cm: 80, depth_cm: 35, height_cm: 70 })

    // Other edits keep the elevation; elevation edits keep everything else.
    const moved = await ok<Piece>('update_furniture', { id: piece.id, x_m: 2 })
    expect(moved.position).toMatchObject({ x_m: 2, z_m: 1, elevation_m: 1.4 })
    const raised = await ok<Piece>('update_furniture', { id: piece.id, elevation_m: 0.85 })
    expect(raised.position).toMatchObject({ x_m: 2, z_m: 1, elevation_m: 0.85 })
    expect(raised.footprint).toEqual(moved.footprint)
    expect(stored().position).toEqual([2, 0.85, 1])
    expect(stored()).toMatchObject({ width_cm: 80, depth_cm: 35, height_cm: 70 })
    const lowered = await ok<Piece>('update_furniture', { id: piece.id, elevation_m: 0 })
    expect(lowered.position.elevation_m).toBe(0)

    const listed = await ok<{ furniture: Piece[] }>('list_furniture', {})
    expect(listed.furniture.map((entry) => entry.position.elevation_m).sort()).toEqual([0, 0])
    expect(operations.validateScene().valid).toBe(true)
  })

  test('elevation_m below the floor is refused and nothing is written', async () => {
    expect(await refused('create_furniture', { ...sofa, elevation_m: -0.1 })).toContain(
      'elevation_m must be 0 or more',
    )
    expect(operations.findNodes({ type: 'parametric-furniture' as never })).toHaveLength(0)
    const piece = await ok<Piece>('create_furniture', { ...sofa, elevation_m: 0.5 })
    expect(await refused('update_furniture', { id: piece.id, elevation_m: -1 })).toContain(
      'elevation_m must be 0 or more',
    )
    const node = operations.getNode(piece.id as never) as unknown as { position: number[] }
    expect(node.position[1]).toBe(0.5)
  })

  test('create_furniture warns when the footprint leaves the named room', async () => {
    const piece = await ok<Piece>('create_furniture', { ...sofa, room: roomId, x_m: 4.5, z_m: 2 })
    expect(piece.warnings).toEqual([
      'The footprint reaches past the boundary of the room "Living room".',
    ])
  })

  test('create_furniture refuses bad input with a clear message', async () => {
    expect(await refused('create_furniture', { ...sofa, width_cm: 601 })).toContain(
      'width_cm must be between 5 and 600 cm; got 601',
    )
    expect(await refused('create_furniture', { ...sofa, height_cm: 4 })).toContain(
      'height_cm must be between 5 and 600 cm; got 4',
    )
    expect(await refused('create_furniture', { ...sofa, kind: 'hammock' })).toContain('kind')
    expect(await refused('create_furniture', { ...sofa, colour: 'blue' })).toContain('colour')
    expect(await refused('create_furniture', { ...sofa, extras: { door_count: 2 } })).toContain(
      'door_count',
    )
    expect(await refused('create_furniture', { ...sofa, room: 'Attic' })).toContain(
      'Room not found: "Attic". Rooms: "Living room".',
    )
    expect(await refused('create_furniture', { ...sofa, level: 'Basement' })).toContain(
      'Level not found: "Basement"',
    )
    expect(await refused('create_furniture', { ...sofa, project: 'Nowhere' })).toContain(
      'Project not found: "Nowhere"',
    )
    expect(await refused('create_furniture', { kind: 'sofa', width_cm: 220 })).not.toBe('')
    expect(operations.findNodes({ type: 'parametric-furniture' as never })).toHaveLength(0)
  })

  test('update_furniture changes any parameter and validates the whole piece', async () => {
    const made = await ok<Piece>('create_furniture', {
      ...sofa,
      room: roomId,
      extras: { arm_width_cm: 20 },
    })
    const wider = await ok<Piece>('update_furniture', {
      id: made.id,
      name: 'Long sofa',
      width_cm: 260,
      extras: { seat_height_cm: 40 },
      x_m: 2,
      rotation_deg: 180,
    })
    expect(wider).toMatchObject({ id: made.id, name: 'Long sofa', width_cm: 260, kind: 'sofa' })
    expect(wider.extras).toEqual({ arm_width_cm: 20, seat_height_cm: 40 })
    expect(wider.position).toMatchObject({ x_m: 2, z_m: 2, rotation_deg: 180 })

    const table = await ok<Piece>('update_furniture', { id: made.id, kind: 'table' })
    expect(table.kind).toBe('table')
    expect(table.extras).toEqual({})
    expect(operations.validateScene().valid).toBe(true)

    expect(await refused('update_furniture', { id: made.id, depth_cm: 2 })).toContain(
      'depth_cm must be between 5 and 600 cm; got 2',
    )
    expect(
      await refused('update_furniture', { id: made.id, extras: { arm_width_cm: 20 } }),
    ).toContain('arm_width_cm')
    expect(await refused('update_furniture', { id: 'pfurn_missing', width_cm: 100 })).toContain(
      'Furniture not found: pfurn_missing',
    )
    expect(await refused('update_furniture', { id: roomId, width_cm: 100 })).toContain(
      'is a zone, not parametric furniture',
    )
    expect((await ok<{ furniture: Piece[] }>('list_furniture', {})).furniture[0]?.width_cm).toBe(
      260,
    )
  })

  test('list_furniture lists every piece, or those standing in one room', async () => {
    const inside = await ok<Piece>('create_furniture', { ...sofa, room: roomId })
    const outside = await ok<Piece>('create_furniture', {
      name: 'Hall rug',
      kind: 'rug',
      width_cm: 200,
      depth_cm: 140,
      height_cm: 1,
      x_m: 9,
      z_m: 9,
    })
    const all = await ok<{ count: number; furniture: Piece[] }>('list_furniture', {})
    expect(all.count).toBe(2)
    expect(all.furniture.map((piece) => piece.id).sort()).toEqual([inside.id, outside.id].sort())
    expect(all.furniture.find((piece) => piece.id === outside.id)?.position.room).toBeNull()
    const inRoom = await ok<{ count: number; furniture: Piece[] }>('list_furniture', {
      room: 'Living room',
    })
    expect(inRoom.furniture.map((piece) => piece.id)).toEqual([inside.id])
    expect(await refused('list_furniture', { room: 'Attic' })).toContain('Room not found')
  })

  test('a write is saved to the bound project and found again by project name', async () => {
    const unbound = await ok<Piece>('create_furniture', { ...sofa, room: roomId })
    expect(unbound.persistence?.status).toBe('unbound')

    const meta = await operations.saveScene({ name: 'Flat', graph: operations.exportSceneGraph() })
    operations.setActiveScene(meta)
    const saved = await ok<Piece & { project: string }>('create_furniture', {
      name: 'Desk',
      kind: 'desk',
      width_cm: 140,
      depth_cm: 70,
      height_cm: 74,
    })
    expect(saved.persistence).toBeUndefined()
    expect(saved.project).toBe(meta.projectId ?? meta.id)

    // A fresh session (as after a service restart) opens the project by name.
    const fresh = createTestSceneOperations({ store })
    fresh.bridge.setScene({}, [])
    const server = new McpServer({ name: 'test', version: '0.0.0' })
    registerFurnitureTools(server, fresh.operations)
    const [srvT, cliT] = InMemoryTransport.createLinkedPair()
    const second = new Client({ name: 'test-client-2', version: '0.0.0' })
    await Promise.all([server.connect(srvT), second.connect(cliT)])
    const res = await second.callTool({ name: 'list_furniture', arguments: { project: 'flat' } })
    const listed = JSON.parse((res.content as Array<{ text: string }>)[0]!.text) as {
      count: number
      furniture: Piece[]
    }
    expect(listed.furniture.map((piece) => piece.name).sort()).toEqual(['Blue sofa', 'Desk'])
  })
})
