'use client'

import {
  emitter,
  type SnapshotCapturedEvent,
  type SnapshotCaptureFailedEvent,
  type ThumbnailGenerateEvent,
} from '@pascal-app/core'
import { useEffect } from 'react'

/** A viewpoint to render the open project from; the person's own camera never moves. */
export type LocalViewRequest = Pick<
  ThumbnailGenerateEvent,
  'perspective' | 'ortho' | 'interior' | 'presentation'
> & { size: { w: number; h: number } }

export type LocalViewResult = {
  /** The picture, base64. */
  image: string
  mimeType: string
  width: number
  height: number
  presentation?: ThumbnailGenerateEvent['presentation']
}

type ViewWindow = Window & {
  __pascalViewScene?: (request: LocalViewRequest) => Promise<LocalViewResult>
}

/** How long a request waits for the 3D view to mount and its capture pipeline to come up. */
const READY_WAIT_MS = 60_000
const NOT_READY = /not ready|not built yet|try again/i
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
/** The 3D view answers the capture event once it has mounted; before that nothing listens. */
const viewListens = () => (emitter.all.get('camera-controls:generate-thumbnail')?.length ?? 0) > 0

const isLoopback = (hostname: string) => hostname === '127.0.0.1' || hostname === '[::1]'

/**
 * `window.__pascalViewScene(request)`: one ephemeral frame of the open project from the viewpoint
 * asked, through the editor's own capture pipeline (it waits for the scene to build and stores
 * nothing). The MCP's local renderer drives it from a headless browser on this machine, so the
 * hook exists only on a tab opened on the loopback address.
 */
export function useLocalViewCapture(projectId: string) {
  useEffect(() => {
    if (!isLoopback(window.location.hostname)) return
    const view = window as ViewWindow
    let count = 0
    const captureOnce = (request: LocalViewRequest) =>
      new Promise<LocalViewResult>((resolve, reject) => {
        const requestId = `local-view-${Date.now().toString(36)}-${++count}`
        const stop = () => {
          window.clearTimeout(giveUp)
          emitter.off('snapshot:captured', onCaptured)
          emitter.off('snapshot:capture-failed', onFailed)
        }
        const onCaptured = (event: SnapshotCapturedEvent) => {
          if (event.requestId !== requestId) return
          stop()
          const reader = new FileReader()
          reader.onerror = () => reject(new Error('The picture could not be read'))
          reader.onload = () =>
            resolve({
              image: String(reader.result).replace(/^data:[^,]*,/, ''),
              mimeType: event.blob.type || 'image/png',
              width: event.width,
              height: event.height,
              ...(event.presentation ? { presentation: event.presentation } : {}),
            })
          reader.readAsDataURL(event.blob)
        }
        const onFailed = (event: SnapshotCaptureFailedEvent) => {
          if (event.requestId !== requestId) return
          stop()
          reject(new Error(event.error))
        }
        const giveUp = window.setTimeout(() => {
          stop()
          reject(new Error('The picture took too long'))
        }, READY_WAIT_MS)
        emitter.on('snapshot:captured', onCaptured)
        emitter.on('snapshot:capture-failed', onFailed)
        emitter.emit('camera-controls:generate-thumbnail', {
          projectId,
          requestId,
          ephemeral: true,
          captureMode: 'standard',
          standardSize: request.size,
          ...(request.perspective ? { perspective: request.perspective } : {}),
          ...(request.ortho ? { ortho: request.ortho } : {}),
          ...(request.interior ? { interior: request.interior } : {}),
          ...(request.presentation ? { presentation: request.presentation } : {}),
        })
      })
    // A page just opened has no 3D view yet, and one just mounted answers "not ready" until its
    // renderer is: both pass on their own, so the request waits them out.
    const capture = async (request: LocalViewRequest) => {
      const deadline = Date.now() + READY_WAIT_MS
      for (;;) {
        while (!viewListens()) {
          if (Date.now() > deadline) throw new Error('The 3D view did not start')
          await sleep(250)
        }
        try {
          return await captureOnce(request)
        } catch (error) {
          if (Date.now() > deadline || !(error instanceof Error && NOT_READY.test(error.message)))
            throw error
          await sleep(1000)
        }
      }
    }
    view.__pascalViewScene = capture
    return () => {
      if (view.__pascalViewScene === capture) delete view.__pascalViewScene
    }
  }, [projectId])
}
