import { CODEX_SCROLLBACK_ARGS, CODEX_EDITOR_CAPABILITY_OSC } from '../src/shared/codex'
import { GEMINI_ARGS_KEY, GEMINI_CAPABILITY_OSC, GEMINI_MODEL_KEY } from '../src/shared/gemini'

const powershellOptions = CODEX_SCROLLBACK_ARGS.slice(1).map((arg) => `'${arg.replace(/'/g, "''")}'`).join(', ')

/** Keep Codex & Gemini transcript/model/editor integration active inside Spark Terminal. */
const shellAdapters = `
if (-not (Test-Path Function:\\codex) -and -not (Test-Path Alias:\\codex)) {
  function global:codex {
    $sparkCodexCommand = Get-Command codex -CommandType Application,ExternalScript -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $sparkCodexCommand) { Write-Error 'Codex is not installed or is not on PATH'; return }
    $sparkCodexOptions = @(${powershellOptions})
    if ($args -notcontains '--no-alt-screen') { $sparkCodexOptions = @('--no-alt-screen') + $sparkCodexOptions }
    $sparkPreviousVisual = $env:VISUAL
    try {
      if ($env:SPARK_CODEX_EDITOR) {
        $env:VISUAL = $env:SPARK_CODEX_EDITOR
        [Console]::Write([char]27 + ']${CODEX_EDITOR_CAPABILITY_OSC};editor=spark' + [char]7)
      }
      & $sparkCodexCommand.Source @sparkCodexOptions @args
    } finally {
      $env:VISUAL = $sparkPreviousVisual
      [Console]::Write([char]27 + ']${CODEX_EDITOR_CAPABILITY_OSC};editor=' + [char]7)
    }
  }
}

if (-not (Test-Path Function:\\gemini) -and -not (Test-Path Alias:\\gemini)) {
  function global:gemini {
    $sparkGeminiCommand = Get-Command gemini -CommandType Application,ExternalScript -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $sparkGeminiCommand) { Write-Error 'Gemini CLI is not installed or is not on PATH'; return }
    $sparkGeminiArgs = @()
    $sparkHasModelFlag = $false
    $sparkHasApprovalFlag = $false
    foreach ($item in $args) {
      if ($item -eq '-m' -or $item -eq '--model' -or $item -like '--model=*') {
        $sparkHasModelFlag = $true
      }
      if ($item -eq '--yolo' -or $item -eq '-y' -or $item -eq '--approval-mode' -or $item -like '--approval-mode=*') {
        $sparkHasApprovalFlag = $true
      }
    }
    $sparkSubcommands = @('mcp', 'extensions', 'extension', 'skills', 'skill', 'hooks', 'hook', 'gemma', 'models')
    $sparkSkipModel = ($args.Count -gt 0 -and ($sparkSubcommands -contains $args[0] -or $args -contains '--help' -or $args -contains '-h' -or $args -contains '--version' -or $args -contains '-v' -or $args -contains '--list-models'))
    $sparkPreferredModel = ''
    if (-not $sparkHasModelFlag -and -not $sparkSkipModel) {
      if ($env:SPARK_PREFERENCES_DIR) {
        $sparkModelFile = Join-Path $env:SPARK_PREFERENCES_DIR '${GEMINI_MODEL_KEY}.json'
        if (Test-Path -LiteralPath $sparkModelFile) {
          try {
            $sparkParsedModel = Get-Content -LiteralPath $sparkModelFile -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($sparkParsedModel -is [string]) { $sparkPreferredModel = $sparkParsedModel.Trim() }
          } catch {}
        }
      }
      if (-not $sparkPreferredModel -and $env:SPARK_GEMINI_MODEL) {
        $sparkPreferredModel = $env:SPARK_GEMINI_MODEL.Trim()
      }
      if ($sparkPreferredModel -and $sparkPreferredModel -ne 'auto') {
        $sparkGeminiArgs += @('-m', $sparkPreferredModel)
      }
    }
    if (-not $sparkSkipModel -and $env:SPARK_PREFERENCES_DIR) {
      $sparkArgsFile = Join-Path $env:SPARK_PREFERENCES_DIR '${GEMINI_ARGS_KEY}.json'
      if (Test-Path -LiteralPath $sparkArgsFile) {
        try {
          $sparkParsedArgs = Get-Content -LiteralPath $sparkArgsFile -Raw -Encoding UTF8 | ConvertFrom-Json
          if ($sparkParsedArgs -is [string] -and $sparkParsedArgs.Trim()) {
            $sparkSplitArgs = @($sparkParsedArgs.Trim() -split '\\s+' | Where-Object { $_ })
            for ($idx = 0; $idx -lt $sparkSplitArgs.Count; $idx++) {
              $token = $sparkSplitArgs[$idx]
              if ($sparkHasApprovalFlag -and ($token -eq '--yolo' -or $token -eq '-y' -or $token -like '--approval-mode=*')) { continue }
              if ($sparkHasApprovalFlag -and $token -eq '--approval-mode') { $idx++; continue }
              if ($sparkHasModelFlag -and $token -like '--model=*') { continue }
              if ($sparkHasModelFlag -and ($token -eq '-m' -or $token -eq '--model')) { $idx++; continue }
              $sparkGeminiArgs += $token
            }
          }
        } catch {}
      }
    }
    $sparkPreviousVisual = $env:VISUAL
    $sparkPreviousEditor = $env:EDITOR
    try {
      if ($env:SPARK_CODEX_EDITOR) {
        $env:VISUAL = $env:SPARK_CODEX_EDITOR
        $env:EDITOR = $env:SPARK_CODEX_EDITOR
      }
      [Console]::Write([char]27 + ']${GEMINI_CAPABILITY_OSC};app=gemini' + [char]7)
      & $sparkGeminiCommand.Source @sparkGeminiArgs @args
    } finally {
      $env:VISUAL = $sparkPreviousVisual
      $env:EDITOR = $sparkPreviousEditor
      [Console]::Write([char]27 + ']${GEMINI_CAPABILITY_OSC};app=' + [char]7)
    }
  }
}
`

/** Load normal PowerShell profiles first, then install session-local command adapters. */
export function shellArguments(shellPath: string): string[] {
  return /(?:^|[\\/])(?:pwsh|powershell)(?:\.exe)?$/i.test(shellPath)
    ? ['-NoExit', '-Command', shellAdapters]
    : []
}
