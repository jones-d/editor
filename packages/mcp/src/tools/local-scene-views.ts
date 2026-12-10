import { type ChildProcess, spawn } from 'node:child_process'
import { constants } from 'node:fs'
import { access, mkdtemp, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import type { Readable, Writable } from 'node:stream'
import type {
  SceneViewInterior,
  SceneViewPose,
  SceneViewPresentation,
} from '@pascal-app/core/agent-operations'
import { refuse } from '@pascal-app/core/agent-tools'
import type { SceneViewHost } from './view-scene'

/** One picture of one stored scene from one viewpoint. */
export type SceneRenderRequest = {
  /** The stored scene (project) id the editor opens at /project/<id>. */
  sceneId: string
  viewpoint: SceneViewPose
  size: { w: number; h: number }
  interior?: SceneViewInterior
  presentation?: SceneViewPresentation
}

export type SceneRender = {
  image: Uint8Array
  mimeType: string
  width: number
  height: number
  presentation?: SceneViewPresentation
}

export type LocalSceneRenderer = { render(request: SceneRenderRequest): Promise<SceneRender> }

type RendererConfig = { browser: string; editorUrl: string; timeoutMs: number }

const DEFAULT_EDITOR_URL = 'http://127.0.0.1:4870'
const DEFAULT_TIMEOUT_MS = 180_000
const SCENE_ID = /^[A-Za-z0-9_-]{1,64}$/

/**
 * The renderer's settings from the environment, or null when PASCAL_VIEW_BROWSER (the path of a
 * Chromium executable) is unset: local rendering is opt-in. PASCAL_VIEW_EDITOR_URL names the
 * editor to open, which must be on 127.0.0.1; PASCAL_VIEW_TIMEOUT_MS caps one picture.
 */
export function localRendererConfig(env: NodeJS.ProcessEnv = process.env): RendererConfig | null {
  const browser = env.PASCAL_VIEW_BROWSER
  if (!browser) return null
  const url = new URL(env.PASCAL_VIEW_EDITOR_URL || DEFAULT_EDITOR_URL)
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1') {
    throw new Error(
      `PASCAL_VIEW_EDITOR_URL must be an http://127.0.0.1 address; got ${url.protocol}//${url.host}`,
    )
  }
  const timeout = Number(env.PASCAL_VIEW_TIMEOUT_MS)
  return {
    browser,
    editorUrl: url.origin,
    timeoutMs: Number.isFinite(timeout) && timeout > 0 ? timeout : DEFAULT_TIMEOUT_MS,
  }
}

/**
 * DevTools protocol over the browser's own pipe (fds 3 and 4, NUL-separated JSON): no debugging
 * port is opened and nothing but the standard library is needed.
 */
class Pipe {
  private id = 0
  private buffer = ''
  private pending = new Map<
    number,
    { resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void }
  >()

  constructor(
    private readonly out: Writable,
    input: Readable,
  ) {
    input.setEncoding('utf8')
    input.on('data', (chunk: string) => {
      this.buffer += chunk
      for (let end = this.buffer.indexOf('\0'); end >= 0; end = this.buffer.indexOf('\0')) {
        const message = JSON.parse(this.buffer.slice(0, end)) as {
          id?: number
          result?: Record<string, unknown>
          error?: { message: string }
        }
        this.buffer = this.buffer.slice(end + 1)
        const waiter = message.id === undefined ? undefined : this.pending.get(message.id)
        if (!waiter) continue
        this.pending.delete(message.id as number)
        if (message.error) waiter.reject(new Error(message.error.message))
        else waiter.resolve(message.result ?? {})
      }
    })
    this.out.on('error', () => {})
    input.on('error', () => {})
  }

  send(method: string, params: Record<string, unknown> = {}, sessionId?: string) {
    const id = ++this.id
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.out.write(`${JSON.stringify({ id, method, params, sessionId })}\0`)
    })
  }

  fail(error: Error) {
    for (const waiter of this.pending.values()) waiter.reject(error)
    this.pending.clear()
  }
}

/** Flags that keep the browser off the network: every non-loopback request dies at a dead proxy. */
function browserArgs(profile: string, size: { w: number; h: number }): string[] {
  return [
    '--headless=new',
    '--remote-debugging-pipe',
    `--user-data-dir=${profile}`,
    `--window-size=${size.w},${size.h}`,
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    '--ignore-gpu-blocklist',
    '--proxy-server=http://127.0.0.1:9',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-sync',
    '--disable-extensions',
    '--no-first-run',
    '--no-default-browser-check',
    '--hide-scrollbars',
    '--mute-audio',
    'about:blank',
  ]
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

type Evaluated = {
  result?: { value?: unknown }
  exceptionDetails?: { text?: string; exception?: { description?: string } }
}

async function renderOnce(
  config: RendererConfig,
  request: SceneRenderRequest,
): Promise<SceneRender> {
  if (!SCENE_ID.test(request.sceneId)) throw new Error(`Not a scene id: ${request.sceneId}`)
  await access(config.browser, constants.X_OK).catch(() => {
    throw new Error(`PASCAL_VIEW_BROWSER is not an executable: ${config.browser}`)
  })
  const profile = await mkdtemp(path.join(tmpdir(), 'pascal-view-'))
  let child: ChildProcess | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    child = spawn(config.browser, browserArgs(profile, request.size), {
      // Chromium on macOS hangs at start without the real HOME; nothing else is passed on.
      env: { HOME: homedir(), TMPDIR: tmpdir(), PATH: '/usr/bin:/bin' },
      stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'],
    })
    const pipe = new Pipe(child.stdio[3] as Writable, child.stdio[4] as Readable)
    const gone = new Promise<never>((_, reject) => {
      const stop = (error: Error) => {
        pipe.fail(error)
        reject(error)
      }
      child?.on('error', (error) => stop(new Error(`The browser did not start: ${error.message}`)))
      child?.on('exit', (code) => stop(new Error(`The browser exited early (code ${code})`)))
      timer = setTimeout(
        () => stop(new Error(`No picture within ${Math.round(config.timeoutMs / 1000)} s`)),
        config.timeoutMs,
      )
    })
    gone.catch(() => {})

    const picture = (async () => {
      const { targetId } = await pipe.send('Target.createTarget', { url: 'about:blank' })
      const { sessionId } = (await pipe.send('Target.attachToTarget', {
        targetId,
        flatten: true,
      })) as { sessionId: string }
      const evaluate = async (expression: string) => {
        const answer = (await pipe.send(
          'Runtime.evaluate',
          { expression, awaitPromise: true, returnByValue: true },
          sessionId,
        )) as Evaluated
        if (answer.exceptionDetails) {
          const { exception, text } = answer.exceptionDetails
          throw new Error((exception?.description ?? text ?? 'page error').split('\n')[0])
        }
        return answer.result?.value
      }
      await pipe.send(
        'Emulation.setDeviceMetricsOverride',
        { width: request.size.w, height: request.size.h, deviceScaleFactor: 1, mobile: false },
        sessionId,
      )
      await pipe.send(
        'Page.navigate',
        // `edit=1`: a design variant otherwise opens on its before/after page, not the editor.
        { url: `${config.editorUrl}/project/${request.sceneId}?edit=1` },
        sessionId,
      )
      // The hook mounts with the editor; a page that settles without it is not a project page
      // (unknown id) or an editor build from before the hook.
      for (let state: unknown = 'wait'; state !== 'ready'; ) {
        await sleep(500)
        state = await evaluate(
          `typeof window.__pascalViewScene === 'function' ? 'ready' : document.readyState === 'complete' && /Project not found/.test(document.body?.innerText ?? '') ? 'missing' : 'wait'`,
        ).catch(() => 'wait')
        if (state === 'missing') throw new Error(`The editor has no project ${request.sceneId}`)
      }
      const { viewpoint } = request
      const { projection: _, ...camera } = viewpoint
      const shot = (await evaluate(
        `window.__pascalViewScene(${JSON.stringify({
          size: request.size,
          [viewpoint.projection === 'orthographic' ? 'ortho' : 'perspective']: camera,
          ...(request.interior ? { interior: request.interior } : {}),
          ...(request.presentation ? { presentation: request.presentation } : {}),
        })})`,
      )) as {
        image: string
        mimeType: string
        width: number
        height: number
        presentation?: SceneViewPresentation
      }
      return {
        image: new Uint8Array(Buffer.from(shot.image, 'base64')),
        mimeType: shot.mimeType,
        width: shot.width,
        height: shot.height,
        ...(shot.presentation ? { presentation: shot.presentation } : {}),
      }
    })()
    return await Promise.race([picture, gone])
  } finally {
    clearTimeout(timer)
    child?.removeAllListeners('exit')
    child?.kill('SIGKILL')
    await rm(profile, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
  }
}

/**
 * A renderer of this machine's own: a headless Chromium opens the local editor on the scene and
 * asks it for one frame from the viewpoint (the editor's capture pipeline, so the picture is what
 * a person's tab would show). A fresh browser per picture, one picture at a time. Undefined unless
 * PASCAL_VIEW_BROWSER is set.
 */
export function localSceneRenderer(
  env: NodeJS.ProcessEnv = process.env,
): LocalSceneRenderer | undefined {
  const config = localRendererConfig(env)
  if (!config) return undefined
  let queue: Promise<unknown> = Promise.resolve()
  return {
    render(request) {
      const next = queue.then(() => renderOnce(config, request))
      queue = next.catch(() => {})
      return next
    },
  }
}

/** view_scene's host on the local renderer; undefined (so view_unavailable) when it is not set up. */
export function localSceneViews(env: NodeJS.ProcessEnv = process.env): SceneViewHost | undefined {
  const renderer = localSceneRenderer(env)
  if (!renderer) return undefined
  return {
    capture: async ({ projectId, pose, size, interior, presentation, lighting }) => {
      if (lighting)
        refuse(
          'lighting_unavailable',
          "This Pascal server renders in the scene's own light only: ask again without lighting.",
        )
      try {
        const shot = await renderer.render({
          sceneId: projectId,
          viewpoint: pose,
          size,
          ...(interior ? { interior } : {}),
          ...(presentation ? { presentation } : {}),
        })
        return { ...shot, tab: 'local-renderer', capturedAt: new Date().toISOString() }
      } catch (error) {
        refuse(
          'view_failed',
          `The local renderer made no picture: ${error instanceof Error ? error.message : String(error)}`,
        )
      }
    },
  }
}
