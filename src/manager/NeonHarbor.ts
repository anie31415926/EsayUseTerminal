// Pixel art at a fixed vertical resolution. Only the water, train and beacons move.
export class NeonHarbor {
  private city = document.createElement('canvas')
  private frame = document.createElement('canvas')
  private lights: [number, number][] = []
  private horizon = 260
  private center = 0
  private rail = 306

  draw(target: CanvasRenderingContext2D, time: number, occupied: number) {
    const { width, height } = target.canvas
    const w = Math.round(width * 360 / height)
    const left = window.screenX < 0
    const gap = occupied <= 2 && window.screenX !== 0 ? 1 / 3 : 1 / 6
    const center = Math.round(w * (occupied === 0 ? 0.5 : left ? gap : 1 - gap))
    if (this.city.width !== w || this.center !== center || this.city.height !== 360) {
      this.center = center
      this.city.width = this.frame.width = w
      this.city.height = this.frame.height = 360
      this.build()
    }
    const ctx = this.frame.getContext('2d')!
    const sea = this.horizon
    ctx.drawImage(this.city, 0, 0)
    for (let y = 0; y < 360 - sea; y++) {
      const offset = Math.round((2 + y / 10) * Math.sin(time * 2.4 + y * 4.3 + Math.sin(y * 12 + time)))
      ctx.globalAlpha = 0.62 - y * 0.0045
      ctx.drawImage(this.city, 0, sea - 1 - y * 2, w, 1, offset, sea + y, w, 1)
      ctx.fillStyle = y % 4 ? '#ff4673' : '#ffe598'
      const wave = Math.sin(y * 9.1 + time * 1.3)
      ctx.fillRect(center + Math.round(wave * (y * 0.57 + 5)), sea + y, Math.round(1 + (1 + wave) * 7), 1)
    }
    ctx.globalAlpha = 1
    this.lights.forEach(([x, y], i) => {
      if (Math.sin(time * 2.5 + i * 2) < 0.4) return
      ctx.fillStyle = '#ff267f55'
      ctx.fillRect(x - 2, y - 2, 5, 5)
      ctx.fillStyle = '#ffb8dc'
      ctx.fillRect(x, y, 1, 1)
    })
    this.train(ctx, w, time)
    target.imageSmoothingEnabled = false
    target.drawImage(this.frame, 0, 0, width, height)
  }

  private build() {
    const ctx = this.city.getContext('2d')!
    const w = this.city.width
    const sea = this.horizon
    const c = this.center
    this.lights = []
    let seed = 317
    const random = (max: number) => {
      seed = (seed * 16807) % 2147483647
      return Math.floor(seed / 2147483647 * max)
    }
    function box(color: string | CanvasGradient, x: number, y: number, width: number, height: number) {
      ctx.fillStyle = color
      ctx.fillRect(x, y, width, height)
    }
    const sky = ctx.createLinearGradient(0, 0, 0, sea)
    for (const [i, color] of ['#090d24', '#271440', '#712362', '#e43974', '#ff8857'].entries()) sky.addColorStop(i / 4, color)
    box(sky, 0, 0, w, sea)
    box('#0b0a22', 0, sea, w, 100)
    for (let i = 0; i < w * 0.55; i++) {
      const x = random(w), y = random(130)
      box('#a7cbff88', x, y, 1, 1)
      if (i % 23 === 0) {
        box('#bfd8ff70', x - 1, y, 3, 1)
        box('#bfd8ff70', x, y - 2, 1, 5)
      }
    }
    const radius = Math.min(67, Math.floor(w * 0.135))
    const sun = ctx.createLinearGradient(0, 145 - radius, 0, 145 + radius)
    sun.addColorStop(0, '#fff69d')
    sun.addColorStop(0.43, '#ff9159')
    sun.addColorStop(1, '#ff3178')
    for (let dy = -radius; dy <= radius; dy++) {
      if (dy > -5 && dy % 9 < 1 + dy / 17) continue
      const span = Math.round(Math.sqrt(radius ** 2 - dy ** 2))
      box(sun, c - span, 145 + dy, 2 * span, 1)
    }
    for (let i = 0; i < w / 4; i++) {
      const x = random(w), y = 60 + random(140)
      box(i % 3 ? '#fa5d882b' : '#4c1c5555', x, y, 8 + random(60), 1 + random(2))
    }
    // Three receding skylines leave the center of the channel open.
    for (let layer = 0; layer < 3; layer++) {
      for (let x = -6; x < w;) {
        const b = 5 + layer * 6 + random(10 + layer * 4)
        const distance = Math.abs(x + b / 2 - c)
        const height = 17 + random(38) + Math.round(Math.min(1, distance / 105) * random(65 + layer * 38))
        const top = sea - height
        const face = ['#903469', '#392052', '#100e2b'][layer]
        const edge = ['#b74778', '#50215a', '#201439'][layer]
        const neon = ['#36fafa', '#fd389c', '#ff9567', '#a786ff'][random(4)]
        if (distance > layer * 24) {
          box(face, x, top, b, height)
          box(edge, x + b - 4, top, 4, height)
          box(face, x + 2, top - 4, b - 5, 5)
          if (random(3) === 0) {
            const tip = top - 8 - random(21)
            box(face, x + 4, tip, 1, top - tip)
            this.lights.push([x + 4, tip])
          }
          for (let y = top + 4; y < sea - 2; y += 4) {
            for (let j = x + 2; j < x + b - 4; j += 4) {
              if (random(4) === 0) box(neon + (random(4) ? '65' : 'ee'), j, y, 2, 1)
            }
          }
          if (layer > 0) {
            box(neon, x, top, b, 1)
            box(neon, x + b - 2, top + 2, 1, random(height / 2))
            if (b > 19 && random(3) === 0) {
              for (let row = 0; row < 4; row++) box(neon, x + 2, top + 10 + row * 3, b - 6, 2)
            }
          }
        }
        x += b + random(4)
      }
    }
    // Port pylons with illuminated service decks and a vertical sign.
    for (const side of [-1, 1]) {
      const anchor = c + side * (radius + 13)
      const x = side < 0 ? anchor - 31 : anchor
      const y = side < 0 ? 84 : 113
      const light = side < 0 ? '#ff3897' : '#38eaf2'
      box('#0c0a22', x, y, 31, sea - y)
      box('#221437', x + 4, y - 11, 20, 11)
      box('#100b25', x + 12, y - 43, 2, 36)
      box(light, x + 12, y - 38, 1, 19)
      this.lights.push([x + 12, y - 43])
      for (let row = y; row < sea - 6; row += 17) {
        box('#322046', x - 2, row, 35, 3)
        box(light, x - 2, row + 2, 24, 1)
        for (let j = 0; j < 9; j++) box('#ffc98177', x + 2 + j * 3, row + 8, 1, 3)
      }
      const sign = x + (side < 0 ? 20 : -5)
      box(light, sign, y + 14, 17, 59)
      box('#160f2b', sign + 1, y + 15, 15, 57)
      ctx.font = 'bold 12px "Microsoft YaHei", sans-serif'
      ctx.fillStyle = light
      ctx.textAlign = 'center'
      const text = side < 0 ? '霓虹港' : '電気街'
      for (let i = 0; i < text.length; i++) ctx.fillText(text[i], sign + 8, y + 31 + i * 16)
    }
    box('#100d29', 0, sea - 5, w, 5)
    for (let x = 0; x < w; x += 5) box(x % 3 ? '#ff529e' : '#41f7ff', x, sea - 4, 3, 1)
  }

  private train(ctx: CanvasRenderingContext2D, width: number, time: number) {
    const y = this.rail
    ctx.fillStyle = '#090819'
    ctx.fillRect(0, y, width, 8)
    for (let x = 18; x < width; x += 78) {
      ctx.fillRect(x, y, 7, 60)
      ctx.fillRect(x - 5, y + 8, 17, 4)
    }
    ctx.fillStyle = '#ff3897'
    ctx.fillRect(0, y + 1, width, 1)
    const head = Math.round((time * 39 + this.center + 72) % (width + 270))
    for (let i = 0; i < 5; i++) {
      const x = head - 48 * (i + 1)
      ctx.fillStyle = '#110e26'
      ctx.fillRect(x, y - 10, 47, 10)
      ctx.fillStyle = '#8373ce'
      ctx.fillRect(x + 1, y - 10, 45, 1)
      ctx.fillStyle = '#19ecff'
      ctx.fillRect(x, y - 3, 46, 1)
      for (let j = 0; j < 8; j++) {
        ctx.fillStyle = j % 5 ? '#ffdb99' : '#f37690'
        ctx.fillRect(x + 3 + j * 5, y - 8, 4, 3)
      }
    }
    ctx.fillStyle = '#eaffff'
    ctx.fillRect(head - 3, y - 4, 5, 2)
  }
}
