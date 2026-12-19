# Interaction Audit

Date: 2026-10-30. Scope: existing terminal workflows, not a visual redesign.

## Changes

| Before | After | Why |
| --- | --- | --- |
| The local Codex composer used timed console paste even after packs adopted file transfer. | Both use `NativeDraftTransfer`; submission follows save, helper exit and composer redraw. | Long prompts must remain one message. |
| A send could be followed immediately by a mode toggle or native editing shortcut. | The composer exposes a busy state, blocks mode toggles and native text editing, and retains failed drafts. | Avoid changing the destination while a draft is being transferred. |
| An existing native draft could silently mix with a local prompt. | File transfer rejects an occupied native draft without overwriting or submitting it. | Preserve unsent user work. |
| Context-menu paste read only text. | Menu and keyboard paste use the same screenshot-aware session method. | Identical actions must behave identically. |
| Delayed clipboard text could target a disposed terminal. | Disposal is idempotent and asynchronous paste rechecks session lifetime. | Closing a tab must cancel deferred work. |
| Screenshot previews could resolve after the originating draft was hidden or its image removed. | Visibility, request generation and attachment ownership gate preview creation. | Background work must not open a modal over another tab. |
| Search switched its pointer but left old results behind. | Clear previous highlights, rerun on the new session, clear empty searches and expose no-match feedback. | Results must correspond to the visible terminal. |
| Escape only worked inside the search text field. | The complete search bar is one shortcut scope. | Clicking a search button must not break dismissal. |
| Menus were mouse-only and removed the focused control without restoring input focus. | Shared menu navigation, disabled-item skipping and focus restoration. | All-tabs navigation must work without tiny click targets. |
| Optional storage failure could report a successful directory change as failed. | Live state remains authoritative; stale invalid saved paths are removed. | Persistence failure must not misrepresent a running terminal. |
| Shutdown waited for process-tree termination but not the terminal output channel's exit. | Cleanup also waits for node-pty's public exit event, with a bounded fallback. | Do not tear down Electron while terminal cleanup is still in flight. |
| Packs waited silently and wrote failures into Codex output. | A reusable operation strip shows progress, errors and cancellation; retry releases all controls. | Keep application feedback separate from terminal rendering. |
| A user edit after paste could still be followed by automatic Enter. | Manual input, including routed terminal shortcuts, stops pending automatic operations. Protocol/focus replies are ignored. | Never submit text after the user has taken over editing. |
| Shell readiness checked only text left of the cursor. | Check the complete logical line, including wrapped text and the suffix. Validate packs before creating tabs. | Do not append commands to an existing unsent draft. |
| Folder browse allowed repeated requests before directory validation began. | Picker and apply share one busy lifecycle and recover on cancellation or error. | Avoid competing dialogs and inconsistent directory changes. |
| Settings had no Escape route and send-button focus could disappear. | Centralized settings Escape restores focus; composer send restores only its own focus, never a different input. | Preserve keyboard continuity without stealing focus. |
| Context search toggled an already open search bar closed. | A selected-text search opens or updates the bar; Ctrl+F retains its toggle behavior. | Repeating an explicit find action must not dismiss its destination. |
| The fixed-position search bar covered tab and workspace controls after the title bar grew. | Search owns a layout row above the terminal, checked at 640px and 1280px widths. | Keep search, navigation and terminal output independently accessible. |

## Regression Coverage

- UI integration: local long-text transfer, duplicate Enter, occupied native draft, retry, busy mode toggle, IME confirmation and multiline editing.
- Images: screenshot paste via keyboard and context menu, pending import, close during import, preview after tab hide/removal, native attachment paths and caption submission.
- Search and menus: tab switch, stale decorations/selection, empty query, no matches, Escape from buttons, navigation wrapping, disabled items and restored focus.
- Existing suites: scrollbars, font and viewport resize, output following, tab overflow, title updates, workspace errors, window isolation and process-tree cleanup.
- Interruptions: cancel before readiness, after paste and during file transfer; manual edit/shortcut takeover; late save acknowledgements; retry; device-query replies; occupied prompt suffixes; invalid pack configurations; pending folder picker and restored focus.
- Packaged tests: full pack and a second long local draft through a local composer fixture; actual Codex draft read-back without sending a model request; PowerShell send/output following.

## Boundaries

- Codex is an external application. Native terminal input is not a DOM text field. Full-draft editing requires the session-local PowerShell adapter and Codex's external editor interface; custom aliases are not overridden.
- A backend/model response is not considered part of a transport regression. Local fixture sends and actual Codex draft read-back test different parts of the contract.
- Screenshot-provider behavior can vary with clipboard formats. Tests cover image payloads and the shared paste path, not every WeChat/QQ/Lark client version.
- Generic third-party content packs can still opt into `paste`; their readiness markers and paste implementation need per-application validation.
- The intermittent packaged shutdown fast-fail was reproduced during this audit. After adding the output-channel exit barrier, the combined hover, input-switch and multi-window cleanup scenario passed four consecutive packaged runs. This is bounded evidence, not a guarantee against all native Electron/node-pty shutdown failures.
- Pack feedback is window-wide; its operation stays bound to the originating session when tabs change. Cancel stops automatic submission but cannot roll back an external-editor save already in progress. Check the native draft before retrying. An already dispatched Ctrl+G request can still open the native edit dialog after cancellation; cancelling that dialog preserves its draft.

## Verification For 0.1.18

- `npm run typecheck`, `npm run lint`, and `npm test` passed, including renderer and real Windows PTY suites.
- Packaged EXE: pack/local long-draft fixture, original-tab and close-button hover, latest/history input-mode switching, independent windows and shutdown cleanup passed.
- Source Electron launched detached with ignored stdio: pack/local long-draft fixture and shutdown passed. This checks the silent child-process launch style, not the VBS entry point itself.
- Actual Codex draft read-back matched the full pack and long Unicode draft; no model request was submitted.
- Packaged screenshots and geometry assertions at 640px and 1280px verified search, operation feedback, terminal and composer do not overlap.

## Shutdown Follow-Up: 0.1.19

- Observed an older source coordinator with no visible Spark window, but a renderer, shell and ConPTY still running. Its exact original hiding/loading failure cannot be recovered from the old build, which had no lifecycle log. Removed only that verified orphan process tree; unrelated Codex and project processes were untouched.
- Last-window shutdown and explicit quit share `ApplicationShutdown`, with a 9-second cleanup watchdog and a 3-second Electron quit watchdog. Renderer unload cancellation cannot indefinitely retain a closing window. New-window requests are refused while exiting.
- The window factory also shows on completed loading, destroys failed initial loads, and destroys startup windows that remain unshown after 15 seconds. These paths cannot silently keep an invisible coordinator alive.
- Lifecycle metadata is persisted locally with bounded log rotation, so future failures can distinguish window close requests, window destruction, cleanup completion and final exit. No prompt/output text is logged.
- Unit coverage: concurrent quit requests, late cleanup completion, stalled cleanup, stalled Electron quit, synchronous cleanup error and stale native listeners. Full UI/Windows regression, typecheck and lint passed.
- Packaged and detached-source lifecycle tests ran with the normal single-coordinator lock. Tests attempted to prevent renderer unload, verified one window did not affect its peer, and checked every captured Electron/ConPTY/shell/application descendant was gone after the last window closed. Pack/long-draft injection and hover/input-mode regressions also passed.
- Source startup-load-failure and intentionally stalled-load tests both exited cleanly with a recorded cleanup barrier. Forced-exit fallback covers stalled asynchronous cleanup/quit; it cannot promise recovery from an OS-level process termination failure or a blocked native main thread.

## Cold Codex Startup: 0.1.20

- User screenshots identified the precise failure: no external-editor request, not missing save acknowledgement. Reproduced with Windows PowerShell and Codex 0.166.0 in the A1 workspace. Ctrl+G was sent about 150ms after bracketed paste was enabled, before the first application idle notification. A later manual Ctrl+G opened the editor normally.
- Capability and readiness are now separate: the shell adapter advertises editor support; Codex's OSC 7501 `state=idle` reports actual application readiness. Packs require stable idle for 500ms, resetting on `working`, instead of accepting the early placeholder/loading screen. Local draft transfer rechecks the same session state. No automatic Ctrl+G retry is added.
- Regression coverage now includes early bracketed paste, transient idle followed by startup work, final stable idle, continuous title redraw, and one full transfer/submission. The local composer fixture now drops editor requests before ready, matching the real failure.
- Real startup regression launches Codex from a prepared Windows PowerShell terminal in A1, transfers a pack without any fixed post-Codex-launch delay, then reads it back without model submission. The standalone harness clears PowerShell startup probe text and suppresses color-query replies before launch; it is not a claim that every Windows protocol response path is covered. The unmodified production button flow is covered by the delayed-readiness fixture.
- Verification: typecheck, lint and the complete unit/UI/Windows PTY suite passed. The 0.1.20 packaged EXE passed delayed cold-start pack injection, one-submit checks, long local drafts, multi-window isolation, renderer-unload cancellation and full descendant cleanup. Real Codex 0.166.0 in A1 passed full pack read-back through the prepared-session source harness on the new packaged backend; no model request was submitted.
- Detached source Electron with ignored stdio also passed the delayed-start pack/local-draft fixture and all captured process cleanup checks. This verifies the silent process launch style, not a direct invocation of the VBS shortcut.

## Immediate Working-State Send: 0.1.21

- The 0.1.20 idle guard incorrectly blocked manual input and established-session content packs. Task activity is not composer availability: Codex 0.166.0 allows external editing while a turn is running. OSC task status can also remain stale or be absent.
- Manual drafts now request the existing `NativeDraftTransfer` directly. Packs in an already running Codex bypass shell, idle and settling timers. The cold-launch guard remains scoped to starting Codex, where early editor requests can still be ignored.
- Both paths keep the same full-file transfer and save/helper-exit/redraw acknowledgement barrier. Native transfer submits immediately after that barrier; the extra 250ms paste delay only remains for actual terminal pastes. Existing native drafts, duplicate sends, cancellation and closing a session remain protected.
- Removing the fixed delay exposed a stale-frame race in the continuous-title fixture. Transfer now requires an observed editor-mode suspension before accepting restored bracketed paste; title output from before the handoff cannot masquerade as composer restoration. Disable/enable sequences in a single parsed batch are covered too.
- UI regressions cover working-state sends, missing status, exact Unicode/multiline URL preservation, long drafts and no post-transfer delay. Pack tests cover immediate existing-session transfer, cold startup protection and cancellation after acknowledgement. The composer fixture stays in `working` after submission, covering repeated manual/pack sends without another idle notification.
- `tests/real-codex-send.mjs` exercises the unmodified application input and pack buttons against real Codex 0.166.0 with a loopback-only mock model. It holds an active response, sends a long Unicode/URL draft and an entire content pack while working, then verifies their exact complete strings in the model requests. No request is sent to a real model service. Source-run timings were 243ms for the manual draft and 223ms for the pack; these are measured examples, not a bound under all machine loads.
- Final 0.1.21 verification: typecheck, lint and all unit/UI/Windows PTY tests passed. The packaged EXE passed the continuous-redraw working-state fixture (manual 243ms, pack 235ms), plus the real Codex loopback test in Windows PowerShell (manual 236ms, pack 251ms). The prepared A1 cold-launch draft read-back also passed. Packaged shutdown checks released all captured descendants.
- Detached source launch passed the same pack/local-draft and shutdown checks, with screenshots skipped after Chromium screenshot capture stalled while its window was hidden. Geometry assertions still ran at 640px and 1280px; packaged screenshots were captured separately. This tests the detached launch style, not direct VBS invocation.

## Workspace And Viewport Iteration: 2026-11-02

No version bump or EXE packaging in this iteration, as requested.

| Before | After | Why |
| --- | --- | --- |
| Workspace and pack controls consumed a permanent row after initialization. | `WorkspaceToolbar` owns disclosure, with a title-bar icon and centralized Ctrl+Shift+B / F1 entry. Successful full pack submission collapses it; dirty, busy or invalid workspace state and failed/cancelled packs remain visible. | Recover terminal space without losing configuration or error recovery. |
| Feedback and form rows could resize the terminal before its reading position was captured. | `core/LayoutChanges` notifies every session before geometry/focus changes; `TerminalLayout` owns fit and position recovery. | One shared contract for feedback, workspace, input errors, search and attachments. |
| Success feedback stayed until manually closed. | Success auto-dismisses after 2.2 seconds; errors remain inspectable, and old timers cannot dismiss a newer operation. | Fewer clicks without hiding failures. |
| A two-frame restore covered normal DOM layout but not Codex's delayed transcript replay. | Resize recovery tracks subsequent parsed clear/replay output, with a bounded quiet-period window. `ViewportCheckpoint` uses xterm markers for reflow and logical text relocation after CSI 3 J destroys markers. | Real Codex clears and rebuilds scrollback asynchronously on terminal-size changes. |
| A late font/DPI measurement could leave the initial fit with clipped bottom rows. | Observe the xterm screen as well as its host, fitting again when actual renderer metrics change. | Keep the last rows clear of the composer and status bar. |

- Policy: remain at latest output when already at bottom; preserve the historical logical line otherwise. Wheel, scrollbar, explicit search and terminal input cancel stale recovery. Hidden tabs keep independent checkpoints until visible again. Parent containers cannot become accidental focus-scroll targets.
- Coverage: completion/progress/error/dismissal; workspace disclosure and eligibility; screenshot rows; search open/close and intentional match jumps; input mode, font, window and tab switches; delayed multi-chunk clear-and-replay; hidden checkpoint expiry; rendered DOM viewport synchronization and terminal geometry.
- Source Electron regression: real PTY pack fixture, full long drafts, hover stability, application-input send, latest/history mode switch and full workspace/search/dialog/tab/resize matrix at 640px and 1280px. Screenshots inspected at both widths; shutdown checks release every captured descendant.
- Detached source Electron with ignored stdio passed pack/local-draft, layout geometry and shutdown checks. Screenshot capture was deliberately skipped for that run. This checks the silent child-process launch style, not direct VBS invocation.
- Real Codex 0.166.0 with Windows PowerShell and a loopback-only model passed full long manual/pack delivery while working, then the same latest/history layout matrix over a long transcript. No request was sent to a real model service.
- Verification: typecheck, lint, source build and the full unit/UI/Windows PTY regression passed. Renderer regressions were rerun after the final checkpoint cleanup changes. The real Codex matrix waits for redraw stability before comparing positions; a fixed one-second test sleep was insufficient under concurrent build/test load.
- Recovery is bounded and non-blocking; it does not delay sends or require task idle. Text relocation cannot recreate history that an external application permanently removes or rewrites to different text. This is not a blanket compatibility guarantee for every TUI.

## Codex Test-History Isolation Follow-Up: 2026-11-02

- The real-CLI harness isolated Electron user data but inherited the normal Codex home. Its loopback-only `spark-local-test` sessions therefore appeared in the desktop history. Reopening them without the temporary CLI provider override produced `Model provider 'spark-local-test' not found`. This was a regression-test isolation defect, not a change to the user's normal provider configuration. Earlier claims of no user-profile changes did not account for these history records.
- Verified 16 generated sessions by provider metadata, repository path, exact `SPARK_LOCAL_KICKOFF` user message, long manual-test marker and built-in pack. Archived only these exact IDs through the app's supported archive operation. No session deletion, live SQLite edits, fake provider added to normal configuration, or unrelated process termination.
- `tests/codex-test-home.mjs` now owns temporary Codex configuration, SQLite, logs and sanitized child environment for both Electron regression entry points. It copies no credentials or user configuration. Local provider settings are persisted in that temporary home, rather than existing only as command-line overrides. Draft-only tests default to a closed loopback port.
- Every actual Codex launch checks the shell's home/database environment and refuses to launch if isolation is lost. The send test verifies the rollout exists only under the temporary home and checks the real message boundaries there; auxiliary CLI requests may quote user messages and must not be mistaken for additional submissions. Normal configuration is fingerprinted before/after; process cleanup completes before temporary state removal.
- Unit coverage includes credential exclusion, environment normalization, normal-home/junction rejection, changed-environment/config rejection, CLI-appended TUI preferences, isolated rollout lookup, leak detection and user-config change detection. No EXE packaging or version change in this follow-up.
- Verification: typecheck, lint and `npm test` passed. Source Electron real-Codex modes were run independently: loopback send/layout, native draft read-back, cold pack draft and input-mode switch all passed, including multi-window descendant cleanup. The final normal-home scan found zero active local-test sessions and exactly 16 archived ones; the real configuration SHA256 was unchanged. No external model service was used.
