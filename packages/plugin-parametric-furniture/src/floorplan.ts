import type { FloorplanGeometry, GeometryContext } from '@pascal-app/core'
import { formatFootprint } from './params'
import type { ParametricFurnitureNode } from './schema'

const BACKED_KINDS = new Set(['sofa', 'armchair', 'bed', 'chair'])

/**
 * 2D plan of a piece: its exact `width × depth` footprint, turned as in 3D,
 * with the name and the footprint size written across it. Kinds with a back
 * get a line along the rear edge so the plan shows which way they face. The
 * label stays unrotated so it reads at any angle.
 */
export function buildFurnitureFloorplan(
  node: ParametricFurnitureNode,
  ctx?: GeometryContext,
): FloorplanGeometry {
  const [px, , pz] = node.position
  const width = node.width_cm / 100
  const depth = node.depth_cm / 100
  const view = ctx?.viewState
  const selected = view?.selected ?? false
  const stroke =
    (selected || view?.highlighted) && view?.palette
      ? view.palette.selectedStroke
      : view?.hovered && view?.palette
        ? view.palette.wallHoverStroke
        : '#1f2937'

  const footprint: FloorplanGeometry[] = [
    {
      kind: 'rect',
      x: -width / 2,
      y: -depth / 2,
      width,
      height: depth,
      fill: node.colour,
      fillOpacity: 0.35,
      stroke,
      strokeWidth: 0.015,
    },
  ]
  if (BACKED_KINDS.has(node.kind)) {
    const inset = Math.min(0.1, depth * 0.2)
    footprint.push({
      kind: 'line',
      x1: -width / 2,
      y1: -depth / 2 + inset,
      x2: width / 2,
      y2: -depth / 2 + inset,
      stroke,
      strokeWidth: 0.012,
    })
  }

  const name = node.name?.trim() || node.kind
  const size = formatFootprint(node.width_cm, node.depth_cm)
  // Sized to fit the shorter of the two lines across the narrower plan side.
  const fontSize = Math.max(
    0.04,
    Math.min(0.12, (Math.min(width, depth) * 1.6) / Math.max(name.length, size.length, 1)),
  )
  const label = (text: string, dy: number, fontWeight: number): FloorplanGeometry => ({
    kind: 'text',
    x: px,
    y: pz + dy,
    text,
    fontSize,
    fill: '#111827',
    fontWeight,
    textAnchor: 'middle',
    dominantBaseline: 'middle',
  })

  const children: FloorplanGeometry[] = [
    {
      kind: 'group',
      // Plotted at `-ry` so the plan turns the same way as the 3D view (as shelves do).
      transform: { translate: [px, pz], rotate: -(node.rotation[1] ?? 0) },
      children: footprint,
    },
    label(name, -fontSize * 0.65, 600),
    label(size, fontSize * 0.65, 400),
  ]
  if (selected) children.push({ kind: 'move-handle', point: [px, pz] })
  return { kind: 'group', children }
}
