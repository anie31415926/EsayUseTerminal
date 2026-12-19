import { bus } from './EventBus'

/** Capture terminal reading positions before UI geometry or focus can change them. */
export function preserveViewport<T>(change: () => T): T {
  prepareLayoutChange()
  return change()
}

export function prepareLayoutChange() {
  bus.emit('layout:changing', {})
}
