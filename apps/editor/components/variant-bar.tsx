'use client'

import type { SceneVersionInfo, VariantMeta } from '@pascal-app/mcp/storage'
import { ChevronDown, Columns2, History, Lock, LockOpen } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { cn } from '@/lib/utils'

type ProjectVariants = {
  current: string
  baseline: { id: string; name: string; version: number; locked: boolean }
  variants: VariantMeta[]
}

const PILL =
  'flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5 font-medium text-sm transition-colors hover:bg-accent pointer-coarse:min-h-11'
const ROW =
  'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent pointer-coarse:min-h-11'

const AUTHORS: Record<string, string> = {
  editor: 'edited by hand',
  mcp: 'Claude (chat)',
  'baseline-sync': 'as-is update',
}

async function postJson(url: string, body: unknown): Promise<Response> {
  return fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

/**
 * The project's as-is house and its design variants: switch between them, start a new one, lock
 * the as-is house, open the before/after, and browse the saved versions.
 */
export function VariantBar({
  sceneId,
  asIsUpdate,
  onAsIsUpdateChange,
}: {
  sceneId: string
  asIsUpdate: boolean
  onAsIsUpdateChange: (on: boolean) => void
}) {
  const [project, setProject] = useState<ProjectVariants | null>(null)
  const [open, setOpen] = useState<'variants' | 'history' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const root = useRef<HTMLDivElement>(null)

  const refresh = useCallback(async () => {
    const response = await fetch(`/api/scenes/${sceneId}/variants`).catch(() => null)
    if (response?.ok) setProject((await response.json()) as ProjectVariants)
  }, [sceneId])

  useEffect(() => {
    void refresh()
  }, [refresh])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(null)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(null)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  if (!project) return null
  const { baseline, variants } = project
  const isBaseline = baseline.id === sceneId
  const current = variants.find((variant) => variant.id === sceneId)

  const act = async (url: string, body: unknown): Promise<Response | null> => {
    setError(null)
    const response = await postJson(url, body).catch(() => null)
    if (!response?.ok) {
      const details = (await response?.json().catch(() => null)) as { details?: string } | null
      setError(typeof details?.details === 'string' ? details.details : 'That did not work.')
      return null
    }
    return response
  }

  const createVariant = async (from: { fromVariant?: string; fromVersion?: number } = {}) => {
    const name = window.prompt('Name this variant (for example “Dressing room – fitted”)')?.trim()
    if (!name) return
    const response = await act(`/api/scenes/${baseline.id}/variants`, {
      action: 'create',
      name,
      ...from,
    })
    if (!response) return
    const variant = (await response.json()) as VariantMeta
    window.location.assign(`/project/${variant.id}?edit=1`)
  }

  const setLocked = async (locked: boolean) => {
    if (await act(`/api/scenes/${baseline.id}/variants`, { action: locked ? 'lock' : 'unlock' })) {
      if (!locked) onAsIsUpdateChange(false)
      await refresh()
    }
  }

  return (
    <div className="relative flex min-w-0 items-center gap-1.5" ref={root}>
      <button
        aria-expanded={open === 'variants'}
        className={PILL}
        onClick={() => setOpen(open === 'variants' ? null : 'variants')}
        type="button"
      >
        {isBaseline && baseline.locked && <Lock className="h-3.5 w-3.5 shrink-0" />}
        <span className="max-w-40 truncate">
          {isBaseline ? 'As is' : (current?.name ?? 'Variant')}
        </span>
        <ChevronDown className="h-3.5 w-3.5 shrink-0" />
      </button>

      {isBaseline && baseline.locked && (
        <label
          className={cn(PILL, 'cursor-pointer', asIsUpdate && 'border-amber-500 text-amber-400')}
          title="The as-is house is locked. Switch this on only when the real house changed (a new scan or measurement); the change then flows into every variant."
        >
          <input
            checked={asIsUpdate}
            className="h-3.5 w-3.5 pointer-coarse:h-5 pointer-coarse:w-5"
            onChange={(event) => onAsIsUpdateChange(event.target.checked)}
            type="checkbox"
          />
          <span className="max-sm:sr-only">Update as-is</span>
        </label>
      )}

      {!isBaseline && (
        <a className={PILL} href={`/compare/${baseline.id}/${sceneId}`} title="Before / after">
          <Columns2 className="h-4 w-4 shrink-0" />
          <span className="hidden lg:inline">Compare</span>
        </a>
      )}

      <button
        aria-expanded={open === 'history'}
        aria-label="Version history"
        className={PILL}
        onClick={() => setOpen(open === 'history' ? null : 'history')}
        title="Version history"
        type="button"
      >
        <History className="h-4 w-4 shrink-0" />
      </button>

      {open === 'variants' && (
        <div className="absolute top-full left-0 z-50 mt-1 w-80 max-w-[calc(100vw-1rem)] rounded-lg border border-border bg-background p-1.5 shadow-xl">
          <a className={cn(ROW, isBaseline && 'bg-accent/60')} href={`/project/${baseline.id}`}>
            {baseline.locked ? (
              <Lock className="h-3.5 w-3.5" />
            ) : (
              <LockOpen className="h-3.5 w-3.5" />
            )}
            <span className="flex-1 truncate">As is</span>
            <span className="text-muted-foreground text-xs">v{baseline.version}</span>
          </a>
          {variants.map((variant) => (
            <div className="flex items-center" key={variant.id}>
              <a
                className={cn(ROW, 'min-w-0 flex-1', variant.id === sceneId && 'bg-accent/60')}
                href={`/project/${variant.id}?edit=1`}
              >
                <span className="flex-1 truncate">{variant.name}</span>
                {variant.conflicts.length > 0 && (
                  <span
                    className="text-amber-400 text-xs"
                    title="The as-is house changed under this variant"
                  >
                    {variant.conflicts.length} to check
                  </span>
                )}
              </a>
              <a
                aria-label={`Compare ${variant.name} with the as-is house`}
                className="rounded-md p-1.5 hover:bg-accent pointer-coarse:p-3"
                href={`/compare/${baseline.id}/${variant.id}`}
                title="Before / after"
              >
                <Columns2 className="h-4 w-4" />
              </a>
            </div>
          ))}
          <div className="my-1 h-px bg-border" />
          <button className={ROW} onClick={() => void createVariant()} type="button">
            New variant from the as-is house…
          </button>
          {current && (
            <button
              className={ROW}
              onClick={() => void createVariant({ fromVariant: current.id })}
              type="button"
            >
              Copy “{current.name}” as a new variant…
            </button>
          )}
          <button className={ROW} onClick={() => void setLocked(!baseline.locked)} type="button">
            {baseline.locked ? 'Unlock the as-is house' : 'Lock the as-is house'}
          </button>
          {error && <p className="px-2 py-1 text-destructive text-xs">{error}</p>}
        </div>
      )}

      {open === 'history' && (
        <HistoryPanel
          act={act}
          asIsUpdate={asIsUpdate}
          isBaseline={isBaseline}
          locked={isBaseline && baseline.locked}
          sceneId={sceneId}
        />
      )}
    </div>
  )
}

function HistoryPanel({
  sceneId,
  isBaseline,
  locked,
  asIsUpdate,
  act,
}: {
  sceneId: string
  isBaseline: boolean
  locked: boolean
  asIsUpdate: boolean
  act: (url: string, body: unknown) => Promise<Response | null>
}) {
  const [versions, setVersions] = useState<SceneVersionInfo[] | null>(null)
  const [message, setMessage] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    fetch(`/api/scenes/${sceneId}/versions?limit=100`)
      .then((response) => (response.ok ? response.json() : { versions: [] }))
      .then((body: { versions: SceneVersionInfo[] }) => {
        if (!cancelled) setVersions(body.versions)
      })
      .catch(() => {
        if (!cancelled) setVersions([])
      })
    return () => {
      cancelled = true
    }
  }, [sceneId])

  const restore = async (version: number) => {
    if (locked && !asIsUpdate) {
      setMessage('The as-is house is locked. Switch on “Update as-is” first, or branch instead.')
      return
    }
    if (
      !window.confirm(`Restore version ${version}? It is saved as a new version; nothing is lost.`)
    )
      return
    const response = await act(`/api/scenes/${sceneId}/versions`, {
      action: 'restore',
      version,
      ...(asIsUpdate ? { asIsUpdate: true } : {}),
    })
    if (response) window.location.reload()
    else setMessage('Restore did not work.')
  }

  const branch = async (version: number) => {
    const name = window.prompt(`Name the variant branched from version ${version}`)?.trim()
    if (!name) return
    const response = await act(`/api/scenes/${sceneId}/versions`, {
      action: 'branch',
      version,
      name,
    })
    if (!response) {
      setMessage('Branching did not work.')
      return
    }
    const variant = (await response.json()) as VariantMeta
    window.location.assign(`/project/${variant.id}?edit=1`)
  }

  return (
    <div className="absolute top-full left-0 z-50 mt-1 max-h-[70dvh] w-96 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-lg border border-border bg-background p-2 shadow-xl">
      <h2 className="px-1 font-semibold text-sm">Version history</h2>
      {message && <p className="px-1 py-1 text-amber-400 text-xs">{message}</p>}
      {versions === null && <p className="px-1 py-2 text-muted-foreground text-xs">Loading…</p>}
      {versions?.length === 0 && (
        <p className="px-1 py-2 text-muted-foreground text-xs">No saved versions yet.</p>
      )}
      <ul className="mt-1 space-y-1">
        {versions?.map((version) => (
          <li className="rounded-md border border-border/50 p-2" key={version.version}>
            <div className="flex items-baseline gap-2">
              <span className="font-medium text-sm">v{version.version}</span>
              <span className="min-w-0 flex-1 truncate text-xs">{version.name ?? ''}</span>
            </div>
            <div className="text-muted-foreground text-xs">
              {new Date(version.createdAt).toLocaleString()} ·{' '}
              {AUTHORS[version.authorKind] ?? version.authorKind}
            </div>
            <div className="mt-1 flex flex-wrap gap-1.5 text-xs pointer-coarse:gap-3">
              <a
                className="rounded border border-border px-2 py-0.5 hover:bg-accent pointer-coarse:px-3 pointer-coarse:py-2"
                href={`/pane/${sceneId}?v=${version.version}`}
                rel="noopener"
                target="_blank"
              >
                Open read-only
              </a>
              {isBaseline && (
                <button
                  className="rounded border border-border px-2 py-0.5 hover:bg-accent pointer-coarse:px-3 pointer-coarse:py-2"
                  onClick={() => void branch(version.version)}
                  type="button"
                >
                  Branch from here
                </button>
              )}
              <button
                className="rounded border border-border px-2 py-0.5 hover:bg-accent pointer-coarse:px-3 pointer-coarse:py-2"
                onClick={() => void restore(version.version)}
                type="button"
              >
                Restore
              </button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  )
}
