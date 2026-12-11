'use client'

import { sceneRegistry, useScene } from '@pascal-app/core'
import { setSurfaceRaycastLayers, useViewer } from '@pascal-app/viewer'
import { useFrame, useThree } from '@react-three/fiber'
import { useEffect, useRef, useState } from 'react'
import {
  type BatchedMesh,
  Box3,
  Euler,
  type InstancedMesh,
  type Intersection,
  Matrix4,
  type Object3D,
  type PerspectiveCamera,
  Quaternion,
  Raycaster,
  Vector2,
  Vector3,
} from 'three'
import type { Bounds, CameraPose, TourPlace, Vec3 } from '@/lib/compare-messages'

const EYE_HEIGHT = 1.55
const TOUR_FOV = 72
const LOOK_SPEED = 0.0045
const MAX_PITCH = 1.35
const CLICK_SLOP_PX = 6
const STEP_M = 1.2
const TURN_RAD = Math.PI / 6
/** How far past a door a click on it carries, and how far short of anything else solid. */
const THROUGH_DOOR_M = 0.9
const STAND_OFF_M = 0.6
const SIGHT_M = 2.5
/** How far above the feet a floor may be and still be stepped onto: a flight of stairs, or a sill. */
const CLIMB_M = 1
const STEP_UP_M = 0.3

const WALKABLE = new Set(['slab', 'stair', 'stair-segment', 'site', 'zone', 'level', 'building'])

type Glide = {
  from: Vector3
  to: Vector3
  yawFrom: number
  yawTo: number
  elapsed: number
  duration: number
  /** Started by the person in this pane, not by the page moving both panes at once. */
  own: boolean
}

/**
 * Where the tour stands and looks. Shared with the camera link, which passes it to the other pane
 * and writes the other pane's here.
 */
export const tour = {
  active: false,
  /** Feet, not eyes. */
  position: new Vector3(),
  yaw: 0,
  pitch: 0,
  glide: null as Glide | null,
  goToLevel: null as ((levelId: string) => void) | null,
  goTo: null as ((place: TourPlace) => void) | null,
}

const euler = new Euler(0, 0, 0, 'YXZ')
const quaternion = new Quaternion()

export function followTourPose(pose: CameraPose) {
  tour.glide = null
  tour.position.set(pose.position[0], pose.position[1] - EYE_HEIGHT, pose.position[2])
  euler.setFromQuaternion(quaternion.fromArray(pose.quaternion), 'YXZ')
  tour.yaw = euler.y
  tour.pitch = euler.x
}

const raycaster = new Raycaster()
setSurfaceRaycastLayers(raycaster.layers)
const DOWN = new Vector3(0, -1, 0)
const matrix = new Matrix4()
const instanceMatrix = new Matrix4()
const normal = new Vector3()
const origin = new Vector3()

type Surface = { point: Vector3; type: string | null; door: boolean; up: boolean }

function shown(object: Object3D): boolean {
  for (let node: Object3D | null = object; node; node = node.parent) {
    if (!node.visible) return false
  }
  return true
}

function surfaceOf(hit: Intersection, owners: Map<Object3D, string>): Surface | null {
  if (!hit.face || !shown(hit.object)) return null
  const nodes = useScene.getState().nodes as Record<string, { type: string } | undefined>
  let type: string | null = null
  let door = false
  for (let object: Object3D | null = hit.object; object; object = object.parent) {
    const owner = owners.get(object)
    if (!owner) continue
    const ownerType = nodes[owner]?.type ?? null
    type ??= ownerType
    if (ownerType === 'door') door = true
  }
  matrix.copy(hit.object.matrixWorld)
  if (hit.instanceId !== undefined && (hit.object as InstancedMesh).isInstancedMesh) {
    ;(hit.object as InstancedMesh).getMatrixAt(hit.instanceId, instanceMatrix)
    matrix.multiply(instanceMatrix)
  } else if (hit.batchId !== undefined && (hit.object as BatchedMesh).isBatchedMesh) {
    ;(hit.object as BatchedMesh).getMatrixAt(hit.batchId, instanceMatrix)
    matrix.multiply(instanceMatrix)
  }
  normal.copy(hit.face.normal).transformDirection(matrix)
  return { point: hit.point, type, door, up: normal.y > 0.7 }
}

function nodeOwners(): Map<Object3D, string> {
  const owners = new Map<Object3D, string>()
  for (const [id, object] of sceneRegistry.nodes) owners.set(object, id)
  return owners
}

const walkable = (surface: Surface) =>
  surface.up && (surface.type === null || WALKABLE.has(surface.type))

/** The floor under a point, looking from waist height so the storey above is not mistaken for it. */
function floorUnder(scene: Object3D, x: number, y: number, z: number, rise = CLIMB_M): number {
  raycaster.set(origin.set(x, y + rise, z), DOWN)
  raycaster.far = rise + 1.4
  const owners = nodeOwners()
  for (const hit of raycaster.intersectObjects(scene.children, true)) {
    const surface = surfaceOf(hit, owners)
    if (surface && walkable(surface)) return surface.point.y
  }
  return y
}

type Room = { id: string; outline: [number, number][]; area: number; centre: Vector3 }

/** The storey's rooms from their drawn outlines, in world metres. */
function roomsOn(levelId: string): Room[] {
  const level = sceneRegistry.nodes.get(levelId)
  if (!level) return []
  level.updateWorldMatrix(true, false)
  const nodes = useScene.getState().nodes as Record<
    string,
    { type: string; parentId?: string; polygon?: [number, number][] }
  >
  const rooms: Room[] = []
  const corner = new Vector3()
  for (const [id, node] of Object.entries(nodes)) {
    if (node.type !== 'zone' || node.parentId !== levelId || !node.polygon) continue
    const outline = node.polygon.map(([x, z]) => {
      level.localToWorld(corner.set(x, 0, z))
      return [corner.x, corner.z] as [number, number]
    })
    let doubled = 0
    let cx = 0
    let cz = 0
    outline.forEach(([x, z], index) => {
      const [nx, nz] = outline[(index + 1) % outline.length] as [number, number]
      const cross = x * nz - nx * z
      doubled += cross
      cx += (x + nx) * cross
      cz += (z + nz) * cross
    })
    if (Math.abs(doubled) < 1e-6) continue
    rooms.push({
      id,
      outline,
      area: Math.abs(doubled) / 2,
      centre: new Vector3(cx / (3 * doubled), 0, cz / (3 * doubled)),
    })
  }
  return rooms
}

function inRoom(room: Room, x: number, z: number): boolean {
  let inside = false
  room.outline.forEach(([ax, az], index) => {
    const [bx, bz] = room.outline[(index + 1) % room.outline.length] as [number, number]
    if (az > z !== bz > z && x < ((bx - ax) * (z - az)) / (bz - az) + ax) inside = !inside
  })
  return inside
}

/** The middle of the storey's biggest room, or of the storey when it has no rooms drawn. */
function levelStandingPoint(scene: Object3D, levelId: string): Vector3 | null {
  const object = sceneRegistry.nodes.get(levelId)
  if (!object) return null
  object.updateWorldMatrix(true, true)
  const room = roomsOn(levelId).sort((a, b) => b.area - a.area)[0]
  const centre = room?.centre.clone() ?? new Box3().setFromObject(object).getCenter(new Vector3())
  const base = object.getWorldPosition(new Vector3()).y
  return centre.setY(floorUnder(scene, centre.x, base, centre.z, STEP_UP_M))
}

/** Somewhere in the room holding `focus` with a clear look at it. */
function standingPointFacing(scene: Object3D, levelId: string, focus: Vector3): Vector3 | null {
  const room = roomsOn(levelId)
    .filter((candidate) => inRoom(candidate, focus.x, focus.z))
    .sort((a, b) => a.area - b.area)[0]
  if (!room) return null
  const flat = (x: number, z: number) => Math.hypot(x - focus.x, z - focus.z)
  // Halfway from the middle of the room to whichever corner is farthest from the changes.
  const [fx, fz] = [...room.outline].sort((a, b) => flat(b[0], b[1]) - flat(a[0], a[1]))[0] as [
    number,
    number,
  ]
  const stand = new Vector3((room.centre.x + fx) / 2, 0, (room.centre.z + fz) / 2)
  if (!inRoom(room, stand.x, stand.z)) stand.copy(room.centre)
  return stand.setY(floorUnder(scene, stand.x, focus.y, stand.z, STEP_UP_M))
}

const storeys = () =>
  Object.entries(
    useScene.getState().nodes as Record<string, { type: string; metadata?: { role?: string } }>,
  )
    .filter(([, node]) => node.type === 'level' && node.metadata?.role !== 'roof')
    .map(([id]) => id)

const baseOf = (levelId: string) =>
  sceneRegistry.nodes.get(levelId)?.getWorldPosition(new Vector3()).y ?? 0

/** A point inside the room to stand on: its middle, or for an L-shape the nearest spot that is. */
function roomStandingPoint(scene: Object3D, levelId: string, room: Room): Vector3 {
  const spot =
    [
      room.centre,
      ...room.outline.map(([x, z]) => new Vector3(x, 0, z).lerp(room.centre, 0.6)),
    ].find((candidate) => inRoom(room, candidate.x, candidate.z)) ?? room.centre
  return spot.clone().setY(floorUnder(scene, spot.x, baseOf(levelId), spot.z, STEP_UP_M))
}

function placeOf(scene: Object3D, place: TourPlace): Vector3 | null {
  if ('point' in place) return new Vector3(...place.point)
  const levelId = (useScene.getState().nodes as Record<string, { parentId?: string } | undefined>)[
    place.roomId
  ]?.parentId
  const room = levelId && roomsOn(levelId).find((candidate) => candidate.id === place.roomId)
  return levelId && room ? roomStandingPoint(scene, levelId, room) : null
}

function glideTo(to: Vector3, yawTo = tour.yaw, own = true) {
  const distance = tour.position.distanceTo(to)
  tour.glide = {
    from: tour.position.clone(),
    to,
    yawFrom: tour.yaw,
    yawTo,
    elapsed: 0,
    duration: Math.min(1.1, Math.max(0.3, distance / 4)),
    own,
  }
}

/**
 * A walk through the house the way a virtual tour does it: drag to look around, click where you
 * want to stand and glide there. Nothing blocks the way, so a click on a door goes through it.
 */
export function TourControls({
  levelId,
  focus,
  place,
  onMoving,
  onExit,
}: {
  /** Where the person asked to start, which wins over the changes. */
  place: TourPlace | null
  /** The storey to start on. */
  levelId: string | null
  /** What to start beside and facing: the changes. */
  focus: Bounds | null
  onMoving: () => void
  onExit: () => void
}) {
  const camera = useThree((state) => state.camera) as PerspectiveCamera
  const scene = useThree((state) => state.scene)
  const canvas = useThree((state) => state.gl.domElement)
  const [target, setTarget] = useState<Vector3 | null>(null)
  const start = useRef({ levelId, focus, place })

  useEffect(() => {
    const fov = camera.fov
    camera.fov = TOUR_FOV
    camera.updateProjectionMatrix()
    const heading = camera.getWorldDirection(new Vector3())
    tour.yaw = Math.atan2(-heading.x, -heading.z)

    const lowest = () => {
      const nodes = useScene.getState().nodes as Record<
        string,
        { type: string; metadata?: { role?: string } }
      >
      let best: Vector3 | null = null
      for (const [id, node] of Object.entries(nodes)) {
        if (node.type !== 'level' || node.metadata?.role === 'roof') continue
        const point = levelStandingPoint(scene, id)
        if (point && (!best || point.y < best.y)) best = point
      }
      return best
    }
    const { levelId: startLevel, focus: startFocus, place: startPlace } = start.current
    const asked = startPlace && placeOf(scene, startPlace)
    const stand =
      asked || (startLevel && levelStandingPoint(scene, startLevel)) || lowest() || new Vector3()
    if (!asked && startFocus && startLevel) {
      const centre = new Vector3(
        (startFocus.min[0] + startFocus.max[0]) / 2,
        stand.y,
        (startFocus.min[2] + startFocus.max[2]) / 2,
      )
      const facing = standingPointFacing(scene, startLevel, centre)
      if (facing) stand.copy(facing)
      tour.yaw = Math.atan2(stand.x - centre.x, stand.z - centre.z)
    }
    tour.position.copy(stand)
    tour.pitch = 0
    tour.glide = null
    tour.active = true
    tour.goToLevel = (id) => {
      const point = levelStandingPoint(scene, id)
      if (point) glideTo(point, tour.yaw, false)
    }
    tour.goTo = (next) => {
      const point = placeOf(scene, next)
      if (point) glideTo(point, tour.yaw, false)
    }

    const pointer = new Vector2()
    const forward = new Vector3()
    let press: { x: number; y: number; id: number; moved: boolean } | null = null

    const stepBy = (metres: number) => {
      forward.set(-Math.sin(tour.yaw), 0, -Math.cos(tour.yaw))
      const to = tour.position.clone().addScaledVector(forward, metres)
      to.y = floorUnder(scene, to.x, to.y, to.z)
      glideTo(to)
    }

    const moveToClick = (event: PointerEvent) => {
      const rect = canvas.getBoundingClientRect()
      pointer.set(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        -((event.clientY - rect.top) / rect.height) * 2 + 1,
      )
      raycaster.setFromCamera(pointer, camera)
      raycaster.far = 40
      forward.copy(raycaster.ray.direction).setY(0)
      if (forward.lengthSq() < 1e-6) return
      forward.normalize()
      const owners = nodeOwners()
      let surface: Surface | null = null
      for (const hit of raycaster.intersectObjects(scene.children, true)) {
        surface = surfaceOf(hit, owners)
        if (surface) break
      }
      const to = tour.position.clone()
      if (!surface) to.addScaledVector(forward, SIGHT_M)
      else if (surface.door) to.copy(surface.point).addScaledVector(forward, THROUGH_DOOR_M)
      else if (walkable(surface)) to.copy(surface.point)
      else to.copy(surface.point).addScaledVector(forward, -STAND_OFF_M)
      if (!surface || !walkable(surface)) to.y = tour.position.y
      // Solid things nearer than the stand-off would send the walk backwards.
      if (to.clone().sub(tour.position).setY(0).dot(forward) <= 0) return
      to.y = floorUnder(scene, to.x, to.y, to.z)
      glideTo(to)
      setTarget(to)
    }

    const onDown = (event: PointerEvent) => {
      if (event.button !== 0) return
      press = { x: event.clientX, y: event.clientY, id: event.pointerId, moved: false }
      canvas.setPointerCapture(event.pointerId)
    }
    const onMove = (event: PointerEvent) => {
      if (!press || press.id !== event.pointerId) return
      const dx = event.clientX - press.x
      const dy = event.clientY - press.y
      if (!press.moved && Math.hypot(dx, dy) < CLICK_SLOP_PX) return
      press.moved = true
      press.x = event.clientX
      press.y = event.clientY
      tour.glide = tour.glide && { ...tour.glide, yawFrom: 0, yawTo: 0 }
      tour.yaw += dx * LOOK_SPEED
      tour.pitch = Math.min(MAX_PITCH, Math.max(-MAX_PITCH, tour.pitch + dy * LOOK_SPEED))
    }
    const onUp = (event: PointerEvent) => {
      if (!press || press.id !== event.pointerId) return
      const clicked = !press.moved
      press = null
      if (clicked) moveToClick(event)
    }
    const onCancel = () => {
      press = null
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return
      const key = event.key.length === 1 ? event.key.toLowerCase() : event.key
      if (key === 'Escape') onExit()
      else if (key === 'ArrowUp' || key === 'w') stepBy(STEP_M)
      else if (key === 'ArrowDown' || key === 's') stepBy(-STEP_M)
      else if (key === 'ArrowLeft' || key === 'a')
        glideTo(tour.position.clone(), tour.yaw + TURN_RAD)
      else if (key === 'ArrowRight' || key === 'd')
        glideTo(tour.position.clone(), tour.yaw - TURN_RAD)
      else return
      event.preventDefault()
    }

    const touchAction = canvas.style.touchAction
    canvas.style.touchAction = 'none'
    canvas.style.cursor = 'grab'
    canvas.addEventListener('pointerdown', onDown)
    canvas.addEventListener('pointermove', onMove)
    canvas.addEventListener('pointerup', onUp)
    canvas.addEventListener('pointercancel', onCancel)
    window.addEventListener('keydown', onKey)
    return () => {
      canvas.removeEventListener('pointerdown', onDown)
      canvas.removeEventListener('pointermove', onMove)
      canvas.removeEventListener('pointerup', onUp)
      canvas.removeEventListener('pointercancel', onCancel)
      window.removeEventListener('keydown', onKey)
      canvas.style.touchAction = touchAction
      canvas.style.cursor = ''
      tour.active = false
      tour.goToLevel = null
      tour.goTo = null
      tour.glide = null
      camera.fov = fov
      camera.updateProjectionMatrix()
    }
  }, [camera, scene, canvas, onExit])

  useFrame((_, delta) => {
    const glide = tour.glide
    if (glide) {
      glide.elapsed += delta
      const t = Math.min(1, glide.elapsed / glide.duration)
      const eased = t * t * (3 - 2 * t)
      tour.position.lerpVectors(glide.from, glide.to, eased)
      if (glide.yawFrom !== glide.yawTo)
        tour.yaw = glide.yawFrom + (glide.yawTo - glide.yawFrom) * eased
      if (glide.own) onMoving()
      if (t >= 1) {
        tour.glide = null
        setTarget(null)
      }
    }
    camera.position.set(tour.position.x, tour.position.y + EYE_HEIGHT, tour.position.z)
    camera.quaternion.setFromEuler(euler.set(tour.pitch, tour.yaw, 0, 'YXZ'))
    camera.updateMatrixWorld()
  })

  if (!target) return null
  return (
    <mesh
      position={[target.x, target.y + 0.02, target.z]}
      raycast={() => null}
      renderOrder={997}
      rotation={[-Math.PI / 2, 0, 0]}
    >
      <ringGeometry args={[0.22, 0.3, 40]} />
      <meshBasicMaterial color="#ffffff" depthTest={false} opacity={0.85} transparent />
    </mesh>
  )
}

/**
 * In the 3D view, a click on the house (not a drag, which orbits) asks to walk from that room:
 * the spot clicked when it is floor, else the middle of the room under it.
 */
export function EnterOnClick({ onEnter }: { onEnter: (point: Vec3) => void }) {
  const camera = useThree((state) => state.camera)
  const scene = useThree((state) => state.scene)
  const canvas = useThree((state) => state.gl.domElement)

  useEffect(() => {
    const pointer = new Vector2()
    let press: { x: number; y: number; at: number } | null = null
    const onDown = (event: PointerEvent) => {
      if (event.button !== 0) return
      press =
        event.button === 0 ? { x: event.clientX, y: event.clientY, at: event.timeStamp } : null
    }
    const onUp = (event: PointerEvent) => {
      const down = press
      press = null
      if (!down || event.timeStamp - down.at > 400) return
      if (Math.hypot(event.clientX - down.x, event.clientY - down.y) > CLICK_SLOP_PX) return
      const rect = canvas.getBoundingClientRect()
      pointer.set(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        -((event.clientY - rect.top) / rect.height) * 2 + 1,
      )
      raycaster.setFromCamera(pointer, camera)
      raycaster.far = 400
      const owners = nodeOwners()
      // With one storey chosen, those above are hidden but still catch the ray: look under them.
      const chosen = useViewer.getState().selection.levelId
      const bases = storeys()
        .map(baseOf)
        .sort((a, b) => a - b)
      const ceiling = chosen ? (bases.find((base) => base > baseOf(chosen)) ?? Infinity) : Infinity
      let surface: Surface | null = null
      for (const hit of raycaster.intersectObjects(scene.children, true)) {
        if (hit.point.y > ceiling - 0.2) continue
        surface = surfaceOf(hit, owners)
        if (surface) break
      }
      if (!surface) return
      const { x, y, z } = surface.point
      // Otherwise the storey clicked into is the highest one with its floor at or below the point.
      const levelId =
        chosen ??
        storeys()
          .filter((id) => baseOf(id) <= y + 0.05)
          .sort((a, b) => baseOf(b) - baseOf(a))
          .find((id) => roomsOn(id).some((room) => inRoom(room, x, z)))
      const room = levelId && roomsOn(levelId).find((candidate) => inRoom(candidate, x, z))
      if (!levelId || !room) return
      const stand = walkable(surface)
        ? new Vector3(x, floorUnder(scene, x, baseOf(levelId), z, STEP_UP_M), z)
        : roomStandingPoint(scene, levelId, room)
      onEnter(stand.toArray() as Vec3)
    }
    canvas.addEventListener('pointerdown', onDown)
    canvas.addEventListener('pointerup', onUp)
    return () => {
      canvas.removeEventListener('pointerdown', onDown)
      canvas.removeEventListener('pointerup', onUp)
    }
  }, [camera, scene, canvas, onEnter])

  return null
}
