import type { ChildProcess } from 'node:child_process'

export function createStartupMonitor(timeoutMs?: number): Promise<{
  env: Record<string, string>
  wait(child: ChildProcess): Promise<void>
  dispose(): Promise<void>
}>
export function stopFailedStartup(child: ChildProcess | undefined): Promise<void>
export function waitForLauncher(child: ChildProcess, timeoutMs?: number): Promise<void>
