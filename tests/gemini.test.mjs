import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Buffer } from 'node:buffer'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { build } from 'esbuild'

async function loadTs(entryPoint, platform = 'node') {
  const bundled = await build({
    entryPoints: [entryPoint],
    bundle: true,
    write: false,
    platform,
    format: 'esm',
    plugins: [{ name: 'stub-electron', setup(b) { b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'stub' })); b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export const ipcMain = { handle() {} }', loader: 'js' })) } }]
  })
  return import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`)
}

const geminiShared = await loadTs('src/shared/gemini.ts')
const { Preferences } = await loadTs('electron/Preferences.ts')
const { buildGenerateContentUrl, extractResponseText, extractUsage, GeminiService } = await loadTs('electron/geminiService.ts')
const { shellArguments } = await loadTs('electron/shellIntegration.ts')
const { BUILTIN_PACKS } = await loadTs('src/presets/builtin.ts', 'neutral')

test('shared gemini helpers validate, normalize, resolve and parse models', () => {
  assert.equal(geminiShared.isValidGeminiModel('gemini-2.5-pro'), true)
  assert.equal(geminiShared.isValidGeminiModel('gemini-3.1-pro-preview-customtools'), true)
  assert.equal(geminiShared.isValidGeminiModel('bad model; rm -rf /'), false)
  assert.equal(geminiShared.normalizeGeminiModel('  gemini-3-flash-preview  '), 'gemini-3-flash-preview')
  assert.equal(geminiShared.normalizeGeminiModel(''), 'hydrogen')
  assert.equal(geminiShared.normalizeGeminiModel('invalid model!'), 'hydrogen')
  assert.equal(geminiShared.resolveApiGeminiModel('auto'), 'gemini-2.5-pro')
  assert.equal(geminiShared.resolveApiGeminiModel('gemini-3.8-flash'), 'gemini-3.8-flash')

  const parsed = geminiShared.parseGeminiModelList(`
Available Gemini Models:

auto (Auto)
  Description:   Let Gemini CLI decide the best model
  Context limit: 1,048,576 input tokens / 65,536 output tokens

gemini-3.1-pro-preview-customtools (gemini-3.1-pro-preview)
  Context limit: 1,048,576 input tokens / 65,536 output tokens

gemini-2.5-pro (gemini-2.5-pro)
`)
  assert.equal(parsed[0].id, 'hydrogen')
  assert.equal(parsed[1].id, 'auto')
  assert.equal(parsed[2].id, 'gemini-3.1-pro-preview-customtools')
  assert.equal(parsed[2].label, 'gemini-3.1-pro-preview')
  assert.equal(parsed[3].id, 'gemini-2.5-pro')
})

test('geminiService builds endpoints, parses responses, and persists default model', async () => {
  assert.equal(
    buildGenerateContentUrl('https://generativelanguage.googleapis.com', 'gemini-2.5-pro'),
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:generateContent'
  )
  assert.equal(
    buildGenerateContentUrl('https://proxy.example.com/v1beta/', 'gemini-3-flash-preview'),
    'https://proxy.example.com/v1beta/models/gemini-3-flash-preview:generateContent'
  )
  assert.equal(
    extractResponseText({ candidates: [{ content: { parts: [{ text: 'Hello ' }, { text: 'Gemini' }] } }] }),
    'Hello Gemini'
  )
  assert.deepEqual(
    extractUsage({ usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 20, totalTokenCount: 30 } }),
    { promptTokens: 10, candidatesTokens: 20, totalTokens: 30 }
  )

  const dir = await mkdtemp(join(tmpdir(), 'spark-gemini-pref-'))
  try {
    const prefs = new Preferences(dir)
    const service = new GeminiService(prefs)
    assert.equal(service.getDefaultModel(), 'hydrogen')
    assert.equal(service.setDefaultModel('gemini-3-flash-preview'), 'gemini-3-flash-preview')
    assert.equal(service.getDefaultModel(), 'gemini-3-flash-preview')
    assert.equal(prefs.getItem('spark.geminiModel'), 'gemini-3-flash-preview')
    // Invalid model falls back to auto
    assert.equal(service.setDefaultModel('invalid model with spaces'), 'hydrogen')
    assert.equal(service.getDefaultArgs(), '')
    assert.equal(service.setDefaultArgs('  --approval-mode auto_edit  '), '--approval-mode auto_edit')
    assert.equal(service.getDefaultArgs(), '--approval-mode auto_edit')
    assert.equal(prefs.getItem('spark.geminiArgs'), '--approval-mode auto_edit')
    assert.equal(service.setDefaultArgs('bad\nargs'), '')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('PowerShell integration installs gemini wrapper with model/args and builtin packs include Gemini CLI pack', () => {
  const args = shellArguments('C:\\Program Files\\PowerShell\\7\\pwsh.exe')
  assert.equal(args.length, 3)
  assert.ok(args[2].includes('function global:gemini'))
  assert.ok(args[2].includes('spark.geminiModel.json'))
  assert.ok(args[2].includes('spark.geminiArgs.json'))
  assert.ok(args[2].includes('app=gemini'))

  assert.equal(geminiShared.isGeminiLaunchCommand('gemini'), true)
  assert.equal(geminiShared.isGeminiLaunchCommand('gemini --yolo'), true)
  assert.equal(geminiShared.isGeminiLaunchCommand('codex --no-alt-screen'), false)

  const geminiA1Pack = BUILTIN_PACKS.find((p) => p.id === 'gemini-a1-full-access')
  assert.ok(geminiA1Pack, 'Expected built-in gemini-a1-full-access pack')
  assert.equal(geminiA1Pack.launchCommand, 'gemini')
  assert.ok(geminiA1Pack.cwd)
  assert.ok(geminiA1Pack.injectText && geminiA1Pack.injectText.includes('仓记'))
  assert.ok(geminiA1Pack.inputReadyPattern)

  const geminiPack = BUILTIN_PACKS.find((p) => p.id === 'gemini-cli')
  assert.ok(geminiPack, 'Expected built-in gemini-cli pack')
  assert.equal(geminiPack.launchCommand, 'gemini')
  assert.ok(geminiPack.inputReadyPattern)
})
