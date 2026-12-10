/**
 * Render one stored scene with the local renderer and write the picture.
 *
 *   PASCAL_VIEW_BROWSER=/path/to/chromium bun scripts/render-scene.ts <sceneId> [out.png]
 *
 * PASCAL_VIEW_EDITOR_URL names the editor (default http://127.0.0.1:4870).
 */
import { writeFileSync } from 'node:fs'
import { localSceneRenderer } from '../src/tools/local-scene-views'

const [sceneId, out = 'scene.png'] = process.argv.slice(2)
const renderer = localSceneRenderer()
if (!sceneId || !renderer) {
  console.error('usage: PASCAL_VIEW_BROWSER=<chromium> bun scripts/render-scene.ts <sceneId> [out]')
  process.exit(2)
}
const started = Date.now()
const shot = await renderer.render({
  sceneId,
  viewpoint: { projection: 'perspective', position: [-12, 9, 14], target: [0, 1, 0], fov: 45 },
  size: { w: 1280, h: 800 },
})
writeFileSync(out, shot.image)
console.log(
  `${out}: ${shot.mimeType} ${shot.width}x${shot.height}, ${shot.image.byteLength} bytes, ${Date.now() - started} ms`,
)
