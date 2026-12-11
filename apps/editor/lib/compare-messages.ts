/** Messages between the compare page and its two viewer panes (same origin, `postMessage`). */

export type Vec3 = [number, number, number]
export type Bounds = { min: Vec3; max: Vec3 }

export type CameraPose = {
  position: Vec3
  /** Orbit target; absent on the walk-through, when `quaternion` carries the heading. */
  target?: Vec3
  quaternion: [number, number, number, number]
  zoom: number
}

/** What the page sets on both panes. The panes have no controls for these of their own. */
export type ViewState = {
  wallMode: 'up' | 'cutaway' | 'down' | 'translucent'
  levelId: string | null
  stage: '3d' | '2d'
  /** The walk-through: drag to look, click to move. While it is on, `levelId` is where to stand. */
  tour: boolean
  /** Where the walk-through starts, or goes next. */
  place: TourPlace | null
  /** False for a pane the page has covered: it stops drawing until shown again. */
  visible: boolean
}

export type TourPlace = { roomId: string } | { point: Vec3 }

export type PlanView = {
  viewBox: { x: number; y: number; width: number; height: number }
  rotationDeg: number
}

export type PaneRole = 'before' | 'after'

export type PaneHighlights = {
  added: string[]
  moved: string[]
  removed: string[]
  focusLevelId: string | null
  /** Where moved and removed items stood on the other side, by node id. */
  ghosts: Record<string, Bounds>
}

export type PaneMessage =
  | { source: 'pascal-pane'; type: 'ready' }
  /** The model is built and the camera can be set: the page answers with the view to join. */
  | { source: 'pascal-pane'; type: 'scene-ready' }
  | { source: 'pascal-pane'; type: 'camera'; pose: CameraPose }
  | { source: 'pascal-pane'; type: 'exit-tour' }
  /** A click on the house in 3D: walk from there. */
  | { source: 'pascal-pane'; type: 'enter-tour'; point: Vec3 }
  | { source: 'pascal-pane'; type: 'plan'; plan: PlanView }
  | { source: 'pascal-pane'; type: 'bounds'; bounds: Record<string, Bounds> }

export type HostMessage =
  | { source: 'pascal-compare'; type: 'camera'; pose: CameraPose }
  | { source: 'pascal-compare'; type: 'view'; view: Partial<ViewState> }
  | { source: 'pascal-compare'; type: 'plan'; plan: PlanView }
  | { source: 'pascal-compare'; type: 'highlights'; highlights: PaneHighlights }

export const HIGHLIGHT_COLORS = {
  added: '#22c55e',
  moved: '#f59e0b',
  removed: '#ef4444',
} as const
