import type { Terminal } from '@xterm/xterm'

export interface SentMessage {
  number: number
  line: number
  text: string
}

/** Index the transcript, not keystrokes: native CLI edits, resumed chats and packs share one source. */
export function readSentMessages(term: Terminal): SentMessage[] {
  const buffer = term.buffer.normal
  const prompts: { line: number; text: string }[] = []
  for (let line = 0; line < buffer.length; line++) {
    if (buffer.getLine(line)?.isWrapped) continue
    let text = buffer.getLine(line)?.translateToString(true) ?? ''
    if (!/^[›❯>](?: |$)/u.test(text)) continue
    const start = line
    while (line + 1 < buffer.length && buffer.getLine(line + 1)?.isWrapped) {
      text += buffer.getLine(++line)!.translateToString(true)
    }
    // Explicit multiline message continuations are indented by the CLI.
    for (let next = line + 1; next < Math.min(buffer.length, start + 8) && text.length < 600; next++) {
      const continuation = buffer.getLine(next)!
      const value = continuation.translateToString(true)
      if (!value.trim() || (!continuation.isWrapped && !/^ {2}\S/u.test(value))) break
      text += continuation.isWrapped ? value : '\n' + value.trimStart()
    }
    prompts.push({ line: start, text: text.slice(1).trim().slice(0, 600) })
  }
  // The final prompt in the live screen is the composer, including any unsent draft.
  return prompts.filter((prompt, index) => prompt.text && (index < prompts.length - 1 || prompt.line < buffer.baseY))
    .map((prompt, index) => ({ ...prompt, number: index + 1 }))
}
