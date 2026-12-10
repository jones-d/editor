import { expect, test } from 'bun:test'
import { localRendererConfig, localSceneRenderer, localSceneViews } from './local-scene-views'

test('local rendering is off unless PASCAL_VIEW_BROWSER is set', () => {
  expect(localRendererConfig({})).toBeNull()
  expect(localSceneRenderer({})).toBeUndefined()
  expect(localSceneViews({ PASCAL_VIEW_EDITOR_URL: 'http://127.0.0.1:4870' })).toBeUndefined()
})

test('the editor address defaults to loopback and must stay there', () => {
  expect(localRendererConfig({ PASCAL_VIEW_BROWSER: '/chromium' })).toEqual({
    browser: '/chromium',
    editorUrl: 'http://127.0.0.1:4870',
    timeoutMs: 180_000,
  })
  expect(
    localRendererConfig({
      PASCAL_VIEW_BROWSER: '/chromium',
      PASCAL_VIEW_EDITOR_URL: 'http://127.0.0.1:4999/',
      PASCAL_VIEW_TIMEOUT_MS: '60000',
    }),
  ).toMatchObject({ editorUrl: 'http://127.0.0.1:4999', timeoutMs: 60_000 })
  for (const url of ['https://pascal.example.org', 'http://192.168.1.4:4870', 'https://127.0.0.1'])
    expect(() =>
      localRendererConfig({ PASCAL_VIEW_BROWSER: '/chromium', PASCAL_VIEW_EDITOR_URL: url }),
    ).toThrow('127.0.0.1')
})

test('a browser that cannot start refuses view_failed, and lighting is refused up front', async () => {
  const views = localSceneViews({ PASCAL_VIEW_BROWSER: '/nonexistent/chromium' })!
  const request = {
    projectId: 'abc',
    pose: {
      projection: 'perspective' as const,
      position: [1, 1, 1] as [number, number, number],
      target: [0, 0, 0] as [number, number, number],
      fov: 45,
    },
    size: { w: 320, h: 200 },
  }
  await expect(views.capture(request)).rejects.toMatchObject({ code: 'view_failed' })
  await expect(views.capture({ ...request, lighting: 'night' as never })).rejects.toMatchObject({
    code: 'lighting_unavailable',
  })
})
