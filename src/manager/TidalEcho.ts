// The CSS painting and its moving highlights share a 1800 x 1100 coordinate space.
export function drawTide(ctx: CanvasRenderingContext2D, time: number, occupied: number) {
  const { width: w, height: h, style } = ctx.canvas
  const cols = window.innerWidth >= window.innerHeight ? 3 : 2
  const rows = 6 / cols
  const centered = Math.abs(window.screenX) <= 64
  const centerColumn = centered && cols === 3 && occupied > 0
  const free = centerColumn ? 1 : Math.max(1, cols - Math.ceil(occupied / rows))
  const width = w * free / cols
  const height = occupied === 5 ? h / rows : h
  const onLeft = window.screenX < -64
  // Aim at the fully empty columns, but cover the exposed bottom of a partial column too.
  const openBelow = centerColumn && occupied === 1
  const split = centerColumn && !openBelow && occupied < 4
  const span = split ? w / 2 : w * (cols - Math.floor(occupied / rows)) / cols
  const scale = Math.max(openBelow ? w / 1300 : span / 1800, height / 1100)
  const focus = width / scale < 800 ? 846 : 900
  const target = (onLeft ? width / 2 : w - width / 2) - focus * scale
  const start = onLeft ? 0 : w - span
  const x = Math.min(start, Math.max(start + span - 1800 * scale, target))
  const y = h - height + (height - 1100 * scale) * (openBelow ? 0.32 : 0.2)
  const position = x + 'px ' + y + 'px'
  const size = 1800 * scale + 'px'
  ctx.canvas.classList.toggle('tide-split', split)
  if (style.getPropertyValue('--tide-origin') !== position) style.setProperty('--tide-origin', position)
  if (style.getPropertyValue('--tide-width') !== size) style.setProperty('--tide-width', size)
  if (!time) return

  ctx.save()
  if (split) {
    ctx.beginPath()
    ctx.rect(w / 2, 0, w / 2, h)
    ctx.clip()
  }
  ctx.translate(x, y)
  ctx.scale(scale, scale)

  // Broken reflections widen towards the near shore.
  ctx.fillStyle = '#fff1c9'
  for (let i = 1; i <= 108; i++) {
    const depth = (i * 0.618) % 1
    const phase = time * (1.2 + depth) + i * 7.3
    const px = 970 + Math.sin(i * 23) * (37 + 86 * depth) + 6 * Math.cos(phase)
    ctx.globalAlpha = 0.68 * Math.pow(0.5 + 0.5 * Math.sin(phase), 4)
    ctx.fillRect(px, 705 + depth * 255 + 1.8 * Math.sin(phase), 4 + depth * 17, 0.9 + depth)
  }

  for (let i = 1; i <= 46; i++) {
    const depth = (i * 0.7549) % 1
    const fall = (time * (14 + depth * 25) + i * 193) % 1040
    const sway = time * 0.75 + i * 4
    const px = (i * 673 + fall * 0.39 + 42 * Math.cos(sway) + 1800) % 1800
    ctx.globalAlpha = (0.35 + depth * 0.55) * Math.min(1, fall / 90, (1040 - fall) / 220)
    ctx.fillStyle = i % 3 ? '#f6bdd0' : '#ffebe0'
    ctx.beginPath()
    ctx.ellipse(px, fall + 10 * Math.cos(sway), 2 + depth * 4, 0.7 + depth * Math.abs(Math.sin(2 * sway)) * 2, sway, 0, 2 * Math.PI)
    ctx.fill()
  }
  ctx.restore()
}
