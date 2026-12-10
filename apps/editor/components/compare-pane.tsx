'use client'

import { emitter, initSpatialGridSync, sceneRegistry, useScene } from '@pascal-app/core'
import {
  applySceneGraphToEditor,
  type SceneGraph,
  useViewerFloorDisplay,
  ViewerStage,
} from '@pascal-app/editor'
import { InteractiveSystem, SceneEnvironment, useViewer, Viewer } from '@pascal-app/viewer'
import {
  FLOORPLAN_VIEW_EVENT,
  FLOORPLAN_VIEW_SET_EVENT,
  type FloorplanViewEventDetail,
} from '@pascal-app/viewer/ui'
import type { CameraControlsImpl } from '@react-three/drei'
import { useFrame, useThree } from '@react-three/fiber'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Box3, BoxGeometry, EdgesGeometry, type OrthographicCamera, Vector3 } from 'three'
import { EnterOnClick, followTourPose, TourControls, tour } from '@/components/compare-tour'
import { EmbedCameraControls } from '@/components/embed-camera-controls'
import {
  type Bounds,
  type CameraPose,
  HIGHLIGHT_COLORS,
  type HostMessage,
  type PaneHighlights,
  type PaneMessage,
  type PaneRole,
  type TourPlace,
  type ViewState,
} from '@/lib/compare-messages'

const THREE_D_ONLY = ['3d'] as const
const TWO_D_ONLY = ['2d'] as const
const NO_HIGHLIGHTS: PaneHighlights = {
  added: [],
  moved: [],
  removed: [],
  focusLevelId: null,
  ghosts: {},
}

function post(message: PaneMessage) {
  if (window.parent !== window) window.parent.postMessage(message, window.location.origin)
}

function useHostMessages(handler: (message: HostMessage) => void) {
  const latest = useRef(handler)
  latest.current = handler
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return
      const data = event.data as HostMessage | undefined
      if (data?.source === 'pascal-compare') latest.current(data)
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [])
}

/**
 * One side of the before/after compare view, or a read-only look at a saved version: the viewer
 * with no editing tools, which follows and reports its camera, plan view and display modes so the
 * page around it can keep two of them in step.
 */
export function ComparePane({
  id,
  graph,
  role,
}: {
  id: string
  graph: SceneGraph
  role: PaneRole
}) {
  const [loaded, setLoaded] = useState(false)
  const [sceneReady, setSceneReady] = useState(false)
  const [stage, setStage] = useState<'3d' | '2d'>('3d')
  const [highlights, setHighlights] = useState<PaneHighlights>(NO_HIGHLIGHTS)
  const [touring, setTouring] = useState(false)
  const appliedPlan = useRef<string | null>(null)
  const changedBounds = useRef<Bounds | null>(null)
  const startPlace = useRef<TourPlace | null>(null)

  useEffect(() => {
    useScene.getState().unloadScene()
    applySceneGraphToEditor(graph)
    useViewer.getState().resetSelection()
    const stopSpatialSync = initSpatialGridSync()
    setLoaded(true)
    post({ source: 'pascal-pane', type: 'ready' })
    return () => {
      stopSpatialSync()
      useScene.getState().unloadScene()
    }
  }, [graph])

  useViewerFloorDisplay()

  // A chosen storey is shown with the storeys above it out of the way.
  useEffect(() => {
    useViewer.setState({ hideLevelsAboveSelection: true })
    return () => {
      useViewer.setState({ hideLevelsAboveSelection: false })
    }
  }, [])
  const focusLevelId = highlights.focusLevelId

  // The walk-through borrows the viewer's walkthrough display: every storey in place, walls up.
  useEffect(() => {
    const viewer = useViewer.getState()
    if (touring) viewer.setCameraMode('perspective')
    viewer.setWalkthroughMode(touring)
  }, [touring])

  useEffect(() => {
    const onPlan = (event: Event) => {
      const detail = (event as CustomEvent<FloorplanViewEventDetail>).detail
      const key = JSON.stringify(detail)
      if (key === appliedPlan.current || !leads()) return
      appliedPlan.current = key
      post({ source: 'pascal-pane', type: 'plan', plan: detail })
    }
    window.addEventListener(FLOORPLAN_VIEW_EVENT, onPlan)
    return () => window.removeEventListener(FLOORPLAN_VIEW_EVENT, onPlan)
  }, [])

  useLeadTracking(role)

  useHostMessages((message) => {
    if (message.type === 'highlights') setHighlights(message.highlights)
    else if (message.type === 'plan') {
      appliedPlan.current = JSON.stringify(message.plan)
      markFollowed()
      window.dispatchEvent(new CustomEvent(FLOORPLAN_VIEW_SET_EVENT, { detail: message.plan }))
    } else if (message.type === 'view') applyView(message.view, setStage, setTouring, startPlace)
  })

  const planCss = useMemo(() => planHighlightCss(highlights, role), [highlights, role])

  return (
    <div className="dark relative h-screen w-screen overflow-hidden bg-neutral-100 text-foreground">
      <style>{planCss}</style>
      {loaded && (
        <ViewerStage
          className="absolute inset-0"
          mode={touring ? '3d' : stage}
          modes={stage === '2d' && !touring ? TWO_D_ONLY : THREE_D_ONLY}
          onModeChange={() => {}}
          showCompass={false}
          showSwitcher={false}
        >
          <Viewer
            defaultRender={{ shading: 'rendered' }}
            onSceneReadyChange={setSceneReady}
            renderContext="viewer"
            sceneReadyKey={id}
            selectionManager="custom"
            useBvh={false}
          >
            <SceneEnvironment />
            <InteractiveSystem />
            {touring && sceneReady && (
              <TourControls
                focus={changedBounds.current}
                levelId={focusLevelId}
                onExit={exitTour}
                onMoving={markInput}
                place={startPlace.current}
              />
            )}
            {!touring && stage === '3d' && sceneReady && <EnterOnClick onEnter={enterTour} />}
            <EmbedCameraControls sceneReady={sceneReady} selectable={false} />
            <CameraLink />
            <HighlightBoxes
              changedBounds={changedBounds}
              highlights={highlights}
              role={role}
              sceneReady={sceneReady}
            />
          </Viewer>
        </ViewerStage>
      )}
    </div>
  )
}

const exitTour = () => post({ source: 'pascal-pane', type: 'exit-tour' })
const enterTour = (point: [number, number, number]) =>
  post({ source: 'pascal-pane', type: 'enter-tour', point })

function applyView(
  view: Partial<ViewState>,
  setStage: (stage: '3d' | '2d') => void,
  setTouring: (touring: boolean) => void,
  startPlace: { current: TourPlace | null },
) {
  const viewer = useViewer.getState()
  if (view.stage) setStage(view.stage)
  if (view.tour !== undefined) {
    startPlace.current = view.place ?? null
    setTouring(view.tour)
  } else if (tour.active) {
    if (view.place) tour.goTo?.(view.place)
    else if (view.levelId) tour.goToLevel?.(view.levelId)
    return
  }
  if (view.wallMode) viewer.setWallMode(view.wallMode)
  if (view.levelId === null) viewer.resetSelection()
  // A storey that exists only on the other side cannot be shown here.
  else if (view.levelId && useScene.getState().nodes[view.levelId as never]) {
    viewer.setSelection({ levelId: view.levelId as never, zoneId: null, selectedIds: [] })
  }
}

const POSE_EPSILON = 1e-4

function samePose(a: CameraPose | null, b: CameraPose): boolean {
  if (!a) return false
  const near = (x: number[], y: number[]) =>
    x.every((v, i) => Math.abs(v - (y[i] ?? 0)) < POSE_EPSILON)
  return (
    near(a.position, b.position) &&
    near(a.quaternion, b.quaternion) &&
    Math.abs(a.zoom - b.zoom) < POSE_EPSILON
  )
}

/**
/**
 * Which pane's view is passed on. Applying a view received from the other pane changes this one's
 * too, and passing that back makes the two chase each other, so only one side leads at a time:
 * the pane the person is handling, else "after" unless it is itself being led.
 */
const LEAD_MS = 1200
const lead = { role: 'after' as PaneRole, input: 0, followed: 0 }
const markInput = () => {
  lead.input = performance.now()
}
const markFollowed = () => {
  lead.followed = performance.now()
}
function leads(): boolean {
  const now = performance.now()
  if (now - lead.input < LEAD_MS) return true
  return lead.role === 'after' && now - lead.followed > LEAD_MS
}
function useLeadTracking(role: PaneRole) {
  useEffect(() => {
    lead.role = role
    const onMove = (event: PointerEvent) => {
      if (event.buttons !== 0 || document.pointerLockElement) markInput()
    }
    const options = { capture: true, passive: true }
    const events = ['pointerdown', 'wheel', 'keydown', 'touchstart', 'touchmove'] as const
    for (const name of events) window.addEventListener(name, markInput, options)
    window.addEventListener('pointermove', onMove, options)
    return () => {
      for (const name of events) window.removeEventListener(name, markInput, options)
      window.removeEventListener('pointermove', onMove, options)
    }
  }, [role])
}

function CameraLink() {
  const camera = useThree((state) => state.camera)
  const controls = useThree((state) => state.controls) as CameraControlsImpl | null
  const lastPose = useRef<CameraPose | null>(null)
  // The orbit view to come back to: the walk-through takes the orbit controls away.
  const orbit = useRef<CameraPose | null>(null)
  const target = useMemo(() => new Vector3(), [])

  useEffect(() => {
    const pose = orbit.current
    if (controls && pose?.target) void controls.setLookAt(...pose.position, ...pose.target, false)
  }, [controls])

  useHostMessages((message) => {
    if (message.type !== 'camera') return
    const { pose } = message
    markFollowed()
    lastPose.current = pose
    if (!pose.target) followTourPose(pose)
    else if (controls) {
      orbit.current = pose
      void controls.setLookAt(...pose.position, ...pose.target, false)
      if ((camera as OrthographicCamera).isOrthographicCamera)
        void controls.zoomTo(pose.zoom, false)
    }
  })

  useFrame(() => {
    const pose: CameraPose = {
      position: camera.position.toArray() as CameraPose['position'],
      quaternion: camera.quaternion.toArray() as CameraPose['quaternion'],
      zoom: camera.zoom,
    }
    if (!tour.active) {
      if (!controls) return
      pose.target = controls.getTarget(target).toArray() as never
      orbit.current = pose
    }
    if (samePose(lastPose.current, pose) || !leads()) return
    lastPose.current = pose
    post({ source: 'pascal-pane', type: 'camera', pose })
  })

  return null
}

function boundsOf(id: string, box: Box3): Bounds | null {
  const object = sceneRegistry.nodes.get(id)
  if (!object) return null
  object.updateWorldMatrix(true, true)
  box.setFromObject(object)
  if (box.isEmpty()) return null
  return { min: box.min.toArray(), max: box.max.toArray() }
}

type Outline = { key: string; bounds: Bounds; color: string; ghost: boolean }

/**
 * Coloured boxes around what changed: added green and moved amber on the "after" side, removed
 * red on the "before" side. The "after" side also shows where moved and removed items used to
 * stand, as outlines only.
 */
function HighlightBoxes({
  highlights,
  role,
  sceneReady,
  changedBounds,
}: {
  highlights: PaneHighlights
  role: PaneRole
  sceneReady: boolean
  changedBounds: { current: Bounds | null }
}) {
  const [outlines, setOutlines] = useState<Outline[]>([])
  // A storey other than the one that changed is shown without the changes drawn over it.
  const elsewhere = useViewer(
    (state) =>
      !state.walkthroughMode &&
      state.selection.levelId !== null &&
      highlights.focusLevelId !== null &&
      state.selection.levelId !== highlights.focusLevelId,
  )
  const framed = useRef(false)

  useEffect(() => {
    if (!sceneReady) return
    const measure = () => {
      const box = new Box3()
      const next: Outline[] = []
      const own: Record<string, Bounds> = {}
      const add = (ids: string[], color: string) => {
        for (const id of ids) {
          const bounds = boundsOf(id, box)
          if (!bounds) continue
          own[id] = bounds
          next.push({ key: id, bounds, color, ghost: false })
        }
      }
      if (role === 'after') {
        add(highlights.added, HIGHLIGHT_COLORS.added)
        add(highlights.moved, HIGHLIGHT_COLORS.moved)
        for (const id of highlights.moved) {
          const ghost = highlights.ghosts[id]
          if (ghost)
            next.push({
              key: `${id}:was`,
              bounds: ghost,
              color: HIGHLIGHT_COLORS.moved,
              ghost: true,
            })
        }
        for (const id of highlights.removed) {
          const ghost = highlights.ghosts[id]
          if (ghost)
            next.push({
              key: `${id}:gone`,
              bounds: ghost,
              color: HIGHLIGHT_COLORS.removed,
              ghost: true,
            })
        }
      } else {
        add(highlights.removed, HIGHLIGHT_COLORS.removed)
        add(highlights.moved, HIGHLIGHT_COLORS.moved)
      }
      setOutlines(next)
      if (next.length > 0) {
        const all = new Box3()
        for (const { bounds } of next) {
          all.expandByPoint(new Vector3(...bounds.min)).expandByPoint(new Vector3(...bounds.max))
        }
        changedBounds.current = { min: all.min.toArray(), max: all.max.toArray() }
      } else changedBounds.current = null
      if (role === 'before') post({ source: 'pascal-pane', type: 'bounds', bounds: own })
      return next
    }
    measure()
    // Item geometry can land a little after the scene reports ready.
    const retry = window.setTimeout(() => {
      const measured = measure()
      // The "after" side leads: once, it frames everything that changed and the other follows.
      if (role !== 'after' || framed.current || measured.length === 0) return
      framed.current = true
      const all = new Box3()
      for (const { bounds } of measured) {
        all.expandByPoint(new Vector3(...bounds.min)).expandByPoint(new Vector3(...bounds.max))
      }
      all.expandByScalar(1.5)
      emitter.emit('camera-controls:frame', {
        bounds: { min: all.min.toArray(), max: all.max.toArray() },
      })
    }, 2500)
    return () => window.clearTimeout(retry)
  }, [highlights, role, sceneReady, changedBounds])

  if (elsewhere) return null
  return (
    <>
      {outlines.map((outline) => (
        <OutlineBox key={outline.key} outline={outline} />
      ))}
    </>
  )
}

const OUTLINE_PADDING = 0.03

function OutlineBox({ outline }: { outline: Outline }) {
  const { min, max } = outline.bounds
  const size: [number, number, number] = [
    max[0] - min[0] + OUTLINE_PADDING,
    max[1] - min[1] + OUTLINE_PADDING,
    max[2] - min[2] + OUTLINE_PADDING,
  ]
  const center: [number, number, number] = [
    (min[0] + max[0]) / 2,
    (min[1] + max[1]) / 2,
    (min[2] + max[2]) / 2,
  ]
  const [width, height, depth] = size
  const edges = useMemo(
    () => new EdgesGeometry(new BoxGeometry(width, height, depth)),
    [width, height, depth],
  )
  useEffect(() => () => edges.dispose(), [edges])
  return (
    <group position={center}>
      {!outline.ghost && (
        <mesh raycast={() => null} renderOrder={998}>
          <boxGeometry args={size} />
          <meshBasicMaterial color={outline.color} depthWrite={false} opacity={0.22} transparent />
        </mesh>
      )}
      <lineSegments geometry={edges} raycast={() => null} renderOrder={999}>
        <lineBasicMaterial color={outline.color} depthTest={false} transparent />
      </lineSegments>
    </group>
  )
}

/** The plan tags each item's SVG group with its node id; tint the changed ones. */
function planHighlightCss(highlights: PaneHighlights, role: PaneRole): string {
  // Shapes only: set on a group, the stroke is inherited by labels at the default 1 m width.
  const rule = (ids: string[], color: string, fillOpacity = 0.35) =>
    ids.length === 0
      ? ''
      : `${ids
          .map(
            (id) =>
              `[data-floorplan-node-id="${CSS.escape(id)}"] :is(rect,path,polygon,polyline,circle,ellipse,line)`,
          )
          .join(
            ',',
          )}{stroke:${color} !important;fill:${color} !important;fill-opacity:${fillOpacity} !important}`
  return role === 'after'
    ? rule(highlights.added, HIGHLIGHT_COLORS.added) +
        rule(highlights.moved, HIGHLIGHT_COLORS.moved)
    : rule(highlights.removed, HIGHLIGHT_COLORS.removed, 0) +
        rule(highlights.moved, HIGHLIGHT_COLORS.moved)
}
