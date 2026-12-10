'use client'

import type { ChangeEntry, ChangeList } from '@pascal-app/mcp/storage'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { type PointerEvent, useCallback, useEffect, useRef, useState } from 'react'
import {
  type Bounds,
  HIGHLIGHT_COLORS,
  type HostMessage,
  type PaneHighlights,
  type PaneMessage,
  type TourPlace,
  type ViewState,
} from '@/lib/compare-messages'
import type { CompareHighlights, CompareLevel } from '@/lib/compare-server'
import { cn } from '@/lib/utils'

type Side = { id: string; version: number | null; label: string }
type Layout = 'side' | 'slider' | 'toggle'

const BUTTON =
  'rounded-md px-2.5 py-1 font-medium text-xs transition-colors hover:bg-accent aria-pressed:bg-primary aria-pressed:text-primary-foreground'

function paneSrc(side: Side, role: 'before' | 'after', reload: number) {
  const query = new URLSearchParams({ role, r: String(reload) })
  if (side.version) query.set('v', String(side.version))
  return `/pane/${side.id}?${query}`
}

/**
 * Before and after of one project: two read-only viewers kept on the same camera, plan view and
 * display modes, with what changed highlighted and listed.
 */
export function CompareView({
  before,
  after,
  changes,
  highlights,
  conflicts,
  editHref,
  levels,
}: {
  before: Side
  after: Side
  changes: ChangeList
  highlights: CompareHighlights
  conflicts: string[]
  editHref: string
  levels: CompareLevel[]
}) {
  const router = useRouter()
  const beforeFrame = useRef<HTMLIFrameElement>(null)
  const afterFrame = useRef<HTMLIFrameElement>(null)
  const ghosts = useRef<Record<string, Bounds>>({})
  const [layout, setLayout] = useState<Layout>('side')
  const [split, setSplit] = useState(50)
  const [showAfter, setShowAfter] = useState(true)
  const [dragging, setDragging] = useState(false)
  const [stage, setStageState] = useState<ViewState['stage']>('3d')
  const [tour, setTourState] = useState(false)
  const [listOpen, setListOpen] = useState(true)
  const [levelId, setLevelId] = useState(highlights.focusLevelId)
  const view = useRef<ViewState>(null!)
  view.current = { stage, tour, levelId, wallMode: tour ? 'up' : 'cutaway', place: null }
  const [reload, setReload] = useState(0)
  const lastEvent = useRef<Record<string, number>>({})
  const { id: beforeId, version: beforeVersion } = before
  const { id: afterId, version: afterVersion } = after

  const send = useCallback((frame: HTMLIFrameElement | null, message: HostMessage) => {
    frame?.contentWindow?.postMessage(message, window.location.origin)
  }, [])

  const sendHighlights = useCallback(() => {
    const payload: PaneHighlights = { ...highlights, ghosts: ghosts.current }
    send(beforeFrame.current, { source: 'pascal-compare', type: 'highlights', highlights: payload })
    send(afterFrame.current, { source: 'pascal-compare', type: 'highlights', highlights: payload })
  }, [highlights, send])

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return
      const message = event.data as PaneMessage | undefined
      if (message?.source !== 'pascal-pane') return
      const fromBefore = event.source === beforeFrame.current?.contentWindow
      const fromAfter = event.source === afterFrame.current?.contentWindow
      if (!fromBefore && !fromAfter) return
      const other = fromBefore ? afterFrame.current : beforeFrame.current
      switch (message.type) {
        case 'ready':
          sendHighlights()
          send(fromBefore ? beforeFrame.current : afterFrame.current, {
            source: 'pascal-compare',
            type: 'view',
            view: view.current,
          })
          break
        case 'camera':
          send(other, { source: 'pascal-compare', type: 'camera', pose: message.pose })
          break
        case 'plan':
          send(other, { source: 'pascal-compare', type: 'plan', plan: message.plan })
          break
        case 'exit-tour':
          setTourRef.current(false)
          break
        case 'enter-tour':
          setTourRef.current(true, { point: message.point })
          break
        case 'bounds':
          if (fromBefore) {
            ghosts.current = message.bounds
            sendHighlights()
          }
          break
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [send, sendHighlights])

  // Either side being saved (a drag in the editor, a chat edit, an as-is update flowing into the
  // variant) refreshes the comparison.
  useEffect(() => {
    const sources = [
      [beforeId, beforeVersion],
      [afterId, afterVersion],
    ]
      .filter(([, version]) => !version)
      .map(([id]) => {
        const source = new EventSource(`/api/scenes/${id}/events`)
        source.addEventListener('scene', (event) => {
          // The stream replays the current state each time it opens or reconnects: only an event
          // newer than the last one seen is a change.
          const eventId = Number((event as MessageEvent).lastEventId)
          const seen = lastEvent.current[id as string]
          lastEvent.current[id as string] = Math.max(seen ?? 0, eventId)
          if (seen === undefined || eventId <= seen) return
          setReload((count) => count + 1)
          router.refresh()
        })
        return source
      })
    return () => {
      for (const source of sources) source.close()
    }
  }, [beforeId, beforeVersion, afterId, afterVersion, router])

  const sendView = (change: Partial<ViewState>) => {
    const message: HostMessage = { source: 'pascal-compare', type: 'view', view: change }
    send(beforeFrame.current, message)
    send(afterFrame.current, message)
  }
  const setTour = (on: boolean, place: TourPlace | null = null) => {
    if (on) {
      sendView({ stage: '3d', tour: true, wallMode: 'up', place })
      setStageState('3d')
      ;(layout === 'toggle' && !showAfter ? beforeFrame : afterFrame).current?.focus()
    } else sendView({ tour: false, wallMode: 'cutaway', levelId })
    setTourState(on)
  }
  const setTourRef = useRef(setTour)
  setTourRef.current = setTour
  const setStage = (next: ViewState['stage']) => {
    if (tour) setTour(false)
    sendView({ stage: next })
    setStageState(next)
  }
  const setLevel = (next: string | null) => {
    sendView({ levelId: next })
    if (!tour || next) setLevelId(next)
  }

  const onSliderMove = (event: PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect()
    setSplit(Math.min(95, Math.max(5, ((event.clientX - rect.left) / rect.width) * 100)))
  }

  const stacked = layout !== 'side'
  const afterStyle =
    layout === 'slider'
      ? { clipPath: `inset(0 0 0 ${split}%)` }
      : layout === 'toggle'
        ? { visibility: showAfter ? ('visible' as const) : ('hidden' as const) }
        : undefined

  return (
    <div className="dark flex h-screen w-screen flex-col bg-background text-foreground">
      <header className="flex h-12 shrink-0 flex-wrap items-center gap-2 border-border/30 border-b bg-sidebar px-3">
        <Link className={cn(BUTTON, 'border border-border')} href={editHref}>
          Edit “{after.label}”
        </Link>
        <span className="min-w-0 truncate text-muted-foreground text-xs">
          {before.label} → {after.label}
        </span>
        <div className="flex-1" />
        <div className="flex items-center gap-0.5 rounded-lg border border-border p-0.5">
          {(['side', 'slider', 'toggle'] as const).map((option) => (
            <button
              aria-pressed={layout === option}
              className={BUTTON}
              key={option}
              onClick={() => setLayout(option)}
              type="button"
            >
              {option === 'side' ? 'Side by side' : option === 'slider' ? 'Slider' : 'Toggle'}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-0.5 rounded-lg border border-border p-0.5">
          <button
            aria-pressed={stage === '3d' && !tour}
            className={BUTTON}
            onClick={() => setStage('3d')}
            type="button"
          >
            3D
          </button>
          <button
            aria-pressed={stage === '2d' && !tour}
            className={BUTTON}
            onClick={() => setStage('2d')}
            type="button"
          >
            Plan
          </button>
          <button
            aria-pressed={tour}
            className={BUTTON}
            onClick={() => setTour(!tour)}
            title="Walk through the house: drag to look around, click where you want to stand"
            type="button"
          >
            Walk
          </button>
        </div>
        <div className="flex items-center gap-0.5 rounded-lg border border-border p-0.5">
          {levels.map((level) => (
            <button
              aria-pressed={!tour && levelId === level.id}
              className={BUTTON}
              key={level.id}
              onClick={() => setLevel(level.id)}
              title={
                tour
                  ? `Go to the ${level.name.toLowerCase()}`
                  : `Show the ${level.name.toLowerCase()}`
              }
              type="button"
            >
              {level.name}
            </button>
          ))}
          {!tour && (
            <button
              aria-pressed={levelId === null}
              className={BUTTON}
              onClick={() => setLevel(null)}
              title="Show every storey and the roof"
              type="button"
            >
              Whole house
            </button>
          )}
        </div>
        <select
          aria-label="Go to a room"
          className="max-w-36 rounded-lg border border-border bg-transparent px-2 py-1.5 font-medium text-xs"
          onChange={(event) => {
            const place = { roomId: event.target.value }
            if (tour) sendView({ place })
            else setTour(true, place)
          }}
          title="Walk through the house starting in this room"
          value=""
        >
          <option disabled value="">
            Go to a room…
          </option>
          {levels.map((level) => (
            <optgroup key={level.id} label={level.name}>
              {level.rooms.map((room) => (
                <option key={room.id} value={room.id}>
                  {room.name}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        <button
          aria-pressed={listOpen}
          className={cn(BUTTON, 'border border-border')}
          onClick={() => setListOpen((open) => !open)}
          type="button"
        >
          Changes (
          {changes.counts.added +
            changes.counts.removed +
            changes.counts.moved +
            changes.counts.changed}
          )
        </button>
      </header>

      <div className="relative flex min-h-0 flex-1">
        <div
          className={cn('relative min-w-0 flex-1', !stacked && 'flex')}
          onPointerMove={dragging ? onSliderMove : undefined}
          onPointerUp={() => setDragging(false)}
        >
          <div
            className={cn(
              'relative',
              stacked ? 'absolute inset-0' : 'h-full w-1/2 border-border border-r',
            )}
          >
            <iframe
              className="h-full w-full border-0"
              ref={beforeFrame}
              src={paneSrc(before, 'before', reload)}
              title={before.label}
            />
            <PaneLabel side="left">{before.label}</PaneLabel>
          </div>
          <div
            className={cn('relative', stacked ? 'absolute inset-0' : 'h-full w-1/2')}
            style={afterStyle}
          >
            <iframe
              className="h-full w-full border-0"
              ref={afterFrame}
              src={paneSrc(after, 'after', reload)}
              title={after.label}
            />
            <PaneLabel side={layout === 'side' ? 'left' : 'right'}>{after.label}</PaneLabel>
          </div>
          {layout === 'slider' && (
            <>
              <div
                aria-label="Before / after divider"
                aria-orientation="vertical"
                aria-valuemax={95}
                aria-valuemin={5}
                aria-valuenow={Math.round(split)}
                className="absolute top-0 bottom-0 z-20 -ml-2 flex w-4 cursor-ew-resize justify-center"
                onKeyDown={(event) => {
                  if (event.key === 'ArrowLeft') setSplit((value) => Math.max(5, value - 2))
                  if (event.key === 'ArrowRight') setSplit((value) => Math.min(95, value + 2))
                }}
                onPointerDown={(event) => {
                  event.preventDefault()
                  setDragging(true)
                }}
                role="slider"
                style={{ left: `${split}%` }}
                tabIndex={0}
              >
                <div className="h-full w-0.5 bg-white shadow" />
              </div>
              {/* The panes are iframes; cover them while dragging so the pointer stays with this page. */}
              {dragging && <div className="absolute inset-0 z-10 cursor-ew-resize" />}
            </>
          )}
          {layout === 'toggle' && (
            <button
              className="absolute bottom-4 left-1/2 z-20 -translate-x-1/2 rounded-full border border-border bg-background/95 px-4 py-2 font-medium text-sm shadow-xl"
              onClick={() => setShowAfter((shown) => !shown)}
              type="button"
            >
              Showing {showAfter ? after.label : before.label} — switch
            </button>
          )}
        </div>

        {tour && (
          <p className="pointer-events-none absolute bottom-4 left-1/2 z-20 -translate-x-1/2 rounded-full bg-black/70 px-4 py-1.5 text-white text-xs">
            Drag to look around · click where you want to stand · Esc to finish
          </p>
        )}
        {listOpen && (
          <aside className="w-80 shrink-0 overflow-y-auto border-border/30 border-l bg-sidebar p-3 text-sm">
            <h2 className="font-semibold">What changed</h2>
            <p className="mt-1 text-muted-foreground text-xs">
              {changes.summary || 'Nothing differs.'}
            </p>
            <ChangeGroup color={HIGHLIGHT_COLORS.moved} entries={changes.moved} title="Moved" />
            <ChangeGroup color={HIGHLIGHT_COLORS.added} entries={changes.added} title="Added" />
            <ChangeGroup
              color={HIGHLIGHT_COLORS.removed}
              entries={changes.removed}
              title="Removed"
            />
            <ChangeGroup color="#94a3b8" entries={changes.changed} title="Changed" />
            {conflicts.length > 0 && (
              <section className="mt-4 rounded-md border border-amber-500/50 p-2">
                <h3 className="font-medium text-amber-400 text-xs">
                  Needs a look: the as-is house changed under this variant
                </h3>
                <ul className="mt-1 list-disc space-y-1 pl-4 text-xs">
                  {conflicts.map((conflict) => (
                    <li key={conflict}>{conflict}</li>
                  ))}
                </ul>
              </section>
            )}
          </aside>
        )}
      </div>
    </div>
  )
}

function PaneLabel({ side, children }: { side: 'left' | 'right'; children: string }) {
  return (
    <span
      className={cn(
        'pointer-events-none absolute top-3 z-10 rounded-full bg-black/70 px-3 py-1 font-medium text-white text-xs',
        side === 'left' ? 'left-3' : 'right-3',
      )}
    >
      {children}
    </span>
  )
}

function describe(entry: ChangeEntry): string {
  const where = entry.location ? ` (${entry.location})` : ''
  if (entry.kind !== 'moved') return `${entry.name}${where}`
  const parts: string[] = []
  if (entry.distance_m)
    parts.push(`${entry.distance_m} m${entry.direction ? ` ${entry.direction}` : ''}`)
  if (entry.raised_m)
    parts.push(`${entry.raised_m > 0 ? 'raised' : 'lowered'} ${Math.abs(entry.raised_m)} m`)
  if (entry.rotated_deg) parts.push(`turned ${entry.rotated_deg}°`)
  return `${entry.name}${parts.length ? `: ${parts.join(', ')}` : ''}${where}`
}

function ChangeGroup({
  title,
  color,
  entries,
}: {
  title: string
  color: string
  entries: ChangeEntry[]
}) {
  if (entries.length === 0) return null
  return (
    <section className="mt-4">
      <h3 className="flex items-center gap-2 font-medium text-xs">
        <span className="h-2.5 w-2.5 rounded-sm" style={{ background: color }} />
        {title} ({entries.length})
      </h3>
      <ul className="mt-1 space-y-1 text-xs">
        {entries.map((entry) => (
          <li className="text-muted-foreground" key={entry.nodeId}>
            {describe(entry)}
          </li>
        ))}
      </ul>
    </section>
  )
}
