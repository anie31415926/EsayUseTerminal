// Graded photo: https://images.unsplash.com/photo-1548919973-5cef591cdbc9
// CSS paints the skyline at native resolution; only the lights and rain move.
export class Overclock {
  private roads = [
    new Path2D('M612 439 C645 463 675 484 686 526 S708 608 771 716'),
    new Path2D('M787 707 C735 605 719 589 703 533 S667 465 631 443'),
    new Path2D('M43 365 Q82 329 171 315 T328 301'),
    new Path2D('M793 314 Q902 330 1080 374')
  ]

  draw(ctx: CanvasRenderingContext2D, time: number, occupied: number) {
    const { width: w, height: h, style } = ctx.canvas
    const cols = window.innerWidth >= window.innerHeight ? 3 : 2
    const rows = 6 / cols
    const single = Math.abs(window.screenX) <= 64
    // Anchor the tower and river in the remaining columns, down to one free cell.
    const free = single && occupied ? 1 : Math.max(1, cols - Math.floor(occupied / rows))
    const width = w * free / cols
    const height = occupied === 5 ? h / rows : h
    const scale = Math.max(width / 1100, height / 734)
    const offset = Math.min(0, Math.max(width - 1100 * scale, width / 2 - 664 * scale))
    const x = (window.screenX < -64 ? 0 : w - width) + offset
    const y = h - height - Math.max(0, 734 * scale - height) * 0.12
    const position = x + 'px ' + y + 'px'
    if (style.getPropertyValue('--city-origin') !== position) style.setProperty('--city-origin', position)
    const size = 1100 * scale + 'px'
    if (style.getPropertyValue('--city-width') !== size) style.setProperty('--city-width', size)
    if (!time) return

    ctx.save()
    ctx.translate(x, y)
    ctx.scale(scale, scale)
    ctx.globalAlpha = 0.5 + 0.32 * Math.sin(time * 2.2)
    ctx.fillStyle = '#ff8290'
    ctx.shadowBlur = 6
    ctx.shadowColor = '#ff4b66'
    ctx.beginPath()
    ctx.arc(730, 97, 1.25, 0, Math.PI * 2)
    ctx.fill()
    ctx.globalAlpha = 0.48
    ctx.lineWidth = 1.1
    ctx.lineCap = 'round'
    ctx.setLineDash([2, 35, 5, 26, 1, 64])
    this.roads.forEach((road, i) => {
      ctx.strokeStyle = ctx.shadowColor = i % 2 ? '#9df9fa' : '#ff8698'
      ctx.lineDashOffset = -time * (i < 2 ? 18 : 8)
      ctx.stroke(road)
    })
    ctx.restore()

    ctx.save()
    ctx.strokeStyle = '#b9eafa'
    ctx.lineWidth = 0.8
    for (let layer = 1; layer <= 3; layer++) {
      ctx.globalAlpha = 0.035 * layer
      ctx.beginPath()
      for (let i = 1; i < w * h / 15000; i++) {
        const fall = time * (100 + layer * 65 + i % 31)
        const px = (i * 1877.13 + layer * 713 + fall * 0.14) % w
        const py = (i * i * 91.37 + layer * 137 + fall) % (h + 32) - 16
        ctx.moveTo(px, py)
        ctx.lineTo(px + layer * 0.7, py + layer * 5)
      }
      ctx.stroke()
    }
    ctx.restore()
  }
}
