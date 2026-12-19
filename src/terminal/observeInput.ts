import type { Terminal } from '@xterm/xterm'

// xterm emits device replies through onData too. Those must not cancel a user's operation.
// eslint-disable-next-line no-control-regex
const deviceReply = /^(?:\x1b\[[IO]|\x1b\[[?>]?[\d;:]*[cRnt]|\x1b\[\??[\d;]*\$y|\x1b\](?:4;|10;|11;|12;)[^\x07\x1b]*(?:\x07|\x1b\\)|\x1bP[^\x1b]*\x1b\\)+$/

export function observeInput(term: Terminal, onInput: (data: string) => void) {
  return term.onData((data) => {
    if (data && !deviceReply.test(data)) onInput(data)
  })
}
