/**
 * On-screen navigation diagnostics, off unless the page URL carries `navdebug` (or
 * localStorage `pascal:nav-debug` is `1`). Shows the last input events the camera handlers saw,
 * so "the trackpad does nothing" can be told apart: no events, wrong mode, or handled and ignored.
 */
type NavDebug = (source: string, detail: Record<string, unknown>) => void

declare global {
  interface Window {
    __pascalNavDebug?: NavDebug
  }
}

export function installNavDebug(): void {
  if (typeof window === 'undefined' || window.__pascalNavDebug) return
  let enabled = /[?&]navdebug\b/.test(window.location.search)
  try {
    enabled ||= window.localStorage.getItem('pascal:nav-debug') === '1'
  } catch {}
  if (!enabled) return
  const lines: string[] = []
  let count = 0
  const panel = document.createElement('pre')
  panel.setAttribute('data-nav-debug', '')
  panel.style.cssText =
    'position:fixed;left:50%;top:60px;transform:translateX(-50%);z-index:99999;margin:0;padding:8px 10px;max-width:92vw;white-space:pre-wrap;font:11px/1.35 ui-monospace,monospace;color:#9f9;background:rgba(0,0,0,.82);border-radius:6px;pointer-events:none'
  panel.textContent = 'nav debug: waiting for input'
  document.body.appendChild(panel)
  window.__pascalNavDebug = (source, detail) => {
    count += 1
    const text = Object.entries(detail)
      .map(
        ([key, value]) =>
          `${key}=${typeof value === 'number' ? Math.round(value * 100) / 100 : value}`,
      )
      .join(' ')
    lines.push(`#${count} ${source} ${text}`)
    if (lines.length > 8) lines.shift()
    panel.textContent = `${navigator.platform} ${/Chrome/.test(navigator.userAgent) ? 'chrome' : /Safari/.test(navigator.userAgent) ? 'safari' : 'other'}\n${lines.join('\n')}`
  }
  // Raw input, whoever handles it: proves whether the browser delivers the events at all.
  for (const type of ['wheel', 'gesturestart', 'gesturechange'] as const) {
    window.addEventListener(
      type,
      (event) => {
        const e = event as WheelEvent & { scale?: number; rotation?: number; wheelDeltaY?: number }
        const target = event.target instanceof Element ? event.target.tagName.toLowerCase() : '?'
        window.__pascalNavDebug?.(`raw:${type}`, {
          target,
          dx: e.deltaX ?? 0,
          dy: e.deltaY ?? 0,
          wdy: e.wheelDeltaY ?? '-',
          mode: e.deltaMode ?? '-',
          ctrl: e.ctrlKey,
          scale: e.scale ?? '-',
          rot: e.rotation ?? '-',
        })
      },
      { capture: true, passive: true },
    )
  }
}
