import { preferences } from './preferences'

/** Own workspace validation and persistence independently of the workspace bar. */
export class WorkspaceManager {
  current = ''

  constructor(private openTerminal: (cwd: string) => Promise<string>, initialCwd?: string) {
    try { this.current = preferences.getItem('spark.cwd') || '' } catch { /* Storage is optional. */ }
    if (initialCwd !== undefined) this.current = initialCwd
  }

  async initialize(): Promise<void> {
    try {
      if (this.current) this.current = await window.spark.resolveCwd(this.current)
    } catch (error) {
      this.current = ''
      try { preferences.removeItem('spark.cwd') } catch { /* Storage is optional. */ }
      throw error
    }
  }

  async apply(value: string): Promise<string> {
    const cwd = await window.spark.resolveCwd(value)
    if (!await this.openTerminal(cwd)) throw new Error('无法在所选目录启动终端，请检查目录权限和 shell 配置')
    this.current = cwd
    try { preferences.setItem('spark.cwd', cwd) } catch { /* The live workspace still changed successfully. */ }
    return cwd
  }
}
