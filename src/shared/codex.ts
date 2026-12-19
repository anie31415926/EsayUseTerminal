/** Shared by shell integration and content packs; contains no renderer or Node APIs. */
export const CODEX_EDITOR_CAPABILITY_OSC = 7502

export const CODEX_SCROLLBACK_ARGS = [
  '--no-alt-screen',
  // Other TUI -c overrides can force Codex into embedded mode and disable ChatList.
  '-c', 'tui.fullscreen_transcript=false'
] as const
