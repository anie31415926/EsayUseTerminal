import type { WorkspaceSkin } from '../shared/instances'
import { NeonHarbor } from './NeonHarbor'
import { Overclock } from './Overclock'
import { drawTide } from './TidalEcho'

/** Draw only in the open workspace, never over native terminals. */
export class SignalField {
  readonly canvas = document.createElement('canvas')
  private frame = 0
  private last = 0
  private animate = false
  private skin: WorkspaceSkin = 'classic'
  private occupied = 0
  private harbor = new NeonHarbor()
  private overclock?: Overclock
  private reduced = matchMedia('(prefers-reduced-motion: reduce)')
  private resize = new ResizeObserver(() => this.paint(0))

  constructor() {
    this.canvas.className = 'ws-field'
    this.canvas.hidden = true
    this.canvas.setAttribute('aria-hidden', 'true')
    this.resize.observe(this.canvas)
    this.reduced.addEventListener('change', this.sync)
  }

  show(skin: WorkspaceSkin, animate: boolean, occupied = 0) {
    if (skin === this.skin && animate === this.animate && occupied === this.occupied) return
    this.skin = skin
    if (skin !== 'overclock') this.overclock = undefined
    this.occupied = occupied
    this.canvas.hidden = skin === 'classic'
    this.animate = animate
    this.sync()
  }

  private sync = () => {
    cancelAnimationFrame(this.frame)
    if (this.canvas.hidden) return
    this.paint(0)
    if (this.animate && !this.reduced.matches) this.frame = requestAnimationFrame(this.tick)
  }

  private tick = (now: number) => {
    if (now - this.last >= 65) {
      this.paint(now / 1000)
      this.last = now
    }
    this.frame = requestAnimationFrame(this.tick)
  }

  private paint(time: number) {
    const w = this.canvas.clientWidth
    const h = this.canvas.clientHeight
    if (!w || !h) return
    const ctx = this.canvas.getContext('2d')
    if (!ctx) return
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w
      this.canvas.height = h
    }
    ctx.clearRect(0, 0, w, h)
    if (this.skin === 'tide') {
      drawTide(ctx, time, this.occupied)
      return
    }
    if (this.skin === 'overclock') {
      this.overclock ??= new Overclock()
      this.overclock.draw(ctx, time, this.occupied)
      return
    }
    if (this.skin === 'cyberpunk') {
      ctx.globalAlpha = 1
      this.harbor.draw(ctx, time, this.occupied)
      return
    }
    const ink = ctx.createLinearGradient(0, 0, w, 0)
    for (const [i, color] of ['#479cff', '#40ffe0', '#65bfff', '#a89aff', '#49e7ff'].entries()) ink.addColorStop(i / 4, color)
    ctx.strokeStyle = ink
    ctx.fillStyle = ink
    const wave = (x: number, z: number) => h * (0.5 + z * 0.19
      + 0.108 * Math.sin(x * 10 + z * 3 + time * 0.19)
      + 0.071 * Math.cos(x * 17 - z * 1.9 - time * 0.13)
      + 0.044 * Math.sin(x * 6 + z * 4.8 + time * 0.24))
    for (let i = 0; i < 64; i++) {
      const z = i / 63
      ctx.globalAlpha = 0.06 + 0.25 * Math.pow(0.5 + 0.5 * Math.cos(z * 12 - time * 0.65), 4)
      ctx.beginPath()
      for (let x = 0; x <= w + 6; x += 6) ctx.lineTo(x, wave(x / w, z))
      ctx.stroke()
      if (i % 4 === 0) {
        ctx.globalAlpha = 0.7
        const x = (w * (i * 0.617 + time * 0.025)) % w
        ctx.fillRect(x, wave(x / w, z), 3, 2)
      }
    }
    ctx.globalAlpha = 0.36
    for (let i = 1; i < w * h / 4200; i++) {
      const x = (i * 1433.7) % w
      const y = (i * i * 11.71) % h
      ctx.fillRect(x, y, 1.5, 1.5)
    }
    ctx.globalAlpha = 1
  }

  dispose() {
    cancelAnimationFrame(this.frame)
    this.reduced.removeEventListener('change', this.sync)
    this.resize.disconnect()
  }
}
