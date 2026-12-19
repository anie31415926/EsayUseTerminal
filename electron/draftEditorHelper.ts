import { runDraftEditorHelper } from './draftEditorClient'

void runDraftEditorHelper().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
