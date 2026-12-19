# ⚡ Spark Terminal

<img src="build/icon-256.png" width="96" align="right" alt="Spark Terminal icon" />

## P4Lab CLI Handoff

The local P4Lab CLI can register a verified first review directly with the
running instance manager. The authenticated local named pipe adds only that
request, preserving existing listener settings. Default CLI plans enable
read-only monitoring. `--automation dispatch` binds the original terminal/session
and Codex thread; `--auto-reshelve` separately authorizes its validated re-review.
Only the separate new-AI controller requires an explicit exclusive-workspace
acknowledgement in the immutable plan. The modes are mutually exclusive.
The manager shows the task binding and registration state in the review panel.
INITIALIZING waits for fresh eligible state. Locks, drift or an existing repair
binding block writes; they are not bypassed. Closing/stopping the owning manager
revokes authorization. Restart and duplicate connection never resume paused
tasks. New CLI plans leave final submission and post-processing to the platform
after its reviews pass. Spark never calls submit or approve itself. Legacy
manual plans keep their original setting; no paused tasks are revived.

CLI usage and connection-only recovery:
`C:/Users/Admin/AppData/Local/A1Tools/p4lab-cli/README.md`.
The explicit `listen-start` / `listen-stop --execute` local CLI switches use the
saved request list and never resume paused repair or original-terminal bindings.

一个基于 **Electron + xterm.js + node-pty** 的轻量、年轻、可扩展终端窗口。
使用 xterm.js 终端内核，文字采用内置 DOM 渲染，避免独立 WebGL 字形纹理在显存压力下损坏。

## ✨ 功能

- [x] 内嵌真实终端（自动探测 `pwsh` / `powershell` / `cmd`）
- [x] 键盘输入命令、实时显示输出
- [x] 多标签页（Ctrl+Shift+T 新建，Ctrl+Shift+W 关闭，Ctrl+Tab 切换）
- [x] 多个独立窗口：重复启动 EXE、点击标题栏“新窗口”或按 Ctrl+Shift+N；各窗口的终端会话独立，关闭一个不会结束其他窗口的命令
- [x] 标签溢出导航：左右按钮、滚轮横向滚动、全部标签菜单；新建和切换时自动显示当前标签
- [x] 独立的窗口标题行提供完整拖动区域，标签与新建按钮位于下一行，标签增多时也不会挤占窗口拖动空间
- [x] 标签重命名：双击标题或 `F2` 内联编辑，右键可「恢复自动标题」，改名后锁定不被 shell 标题覆盖
- [x] 字体缩放：`Ctrl + =` / `Ctrl + -` / `Ctrl + 0`，或 **Ctrl + 鼠标滚轮**
- [x] 鼠标滚轮滚动、右侧拖动滚动条查看历史（scrollback 50000 行）
- [x] PowerShell 中的 Codex 启动适配：直接输入 `codex` 或使用内容包均保留终端历史滚动，恢复长对话后仍可拖动右侧滚动条；适配仅作用于本应用的新会话，不修改系统配置，已有同名函数或别名保持不变
- [x] 拖文件进终端自动粘贴带引号的路径
- [x] 截图粘贴：支持 Windows 剪贴板图片（包括微信 / QQ / 飞书截图复制的图片），在独立输入框按 Ctrl+V 预览截图，可添加说明、连续粘贴多图、查看原图或移除，Enter / 发送提交给 Codex
- [x] 视频粘贴：在独立输入框按 Ctrl+V 粘贴视频文件，可预览、移除，与截图和说明一起发送本地路径
- [x] 切换工作区：选择文件夹、点击 ✓ 或在路径框按 Enter，立即打开并激活该目录的新终端；原终端继续运行，新标签和内容包沿用所选工作区，无效目录明确报错
- [x] 深色活力主题（青柠 + 电光紫渐变点缀）
- [x] 自定义无框窗口、底部状态栏（shell / 行列 / 缩放比例）

## 🧱 技术栈与架构

```
┌─────────────────────────────────────────────┐
│ Renderer (Chromium, sandboxed)               │
│  ┌─────────────── EventBus ──────────────┐  │
│  │  TerminalController  ←→  TabBar       │  │
│  │       │                    StatusBar   │  │
│  │       ▼                    TitleBar   │  │
│  │  TerminalSession (xterm.js + addons)  │  │
│  └───────────────┬───────────────────────┘  │
└──────────────────┼───────────────────────────┘
                   │ contextBridge (window.spark)
┌──────────────────┼───────────────────────────┐
│ Main (Node.js)   ▼                           │
│  ptyService.ts  ←  node-pty  ←  cmd/pwsh    │
└─────────────────────────────────────────────┘
```

**解耦要点**：
- UI 组件（TabBar/StatusBar/TitleBar）**不直接调用** Controller，全部通过 `core/EventBus` 订阅事件 → 换 UI 框架、加插件都不动核心。
- `TerminalSession` 把 xterm 实例和 pty 连接封装成黑盒，对外只有 `show/hide/focus/setZoom/dispose`。
- 快捷键键位统一在 `src/shortcuts/bindings.ts` 定义，`core/ShortcutManager.ts` 负责组合键匹配、焦点作用域、优先级和注销；组件只注册命令处理函数，不自行监听键盘组合。
- `ui/InputEditor.ts` 只负责未发送文字的编辑、撤销和重做；`terminal/SessionInput.ts` 负责把草稿提交给当前会话，关闭会话时取消延迟发送。
- 截图能力按职责拆分：`electron/clipboardImages.ts` 读取系统图片、归一化 PNG 并管理各窗口的临时文件；`ui/ImageAttachments.ts` 管理附件草稿和预览；`terminal/TerminalInputTarget.ts` 识别应用能力；`SessionInput` 将附件和文字交给终端。扩展其他应用的图片协议不影响剪贴板或预览组件。
- 每个窗口拥有独立的 Electron 主进程。重复启动 EXE、标题栏“新窗口”和 Ctrl+Shift+N 都启动新进程，不再委托旧进程创建窗口。`electron/windowProcess.ts` 负责独立启动和 Chromium 运行目录隔离；`WindowManager.ts` 管理窗口与启动内容包，PTY 按窗口归属列出、操作和回收。
- `electron/Preferences.ts` 通过按键拆分的原子文件共享主题、字号、缩放、工作区和最近内容包，保存在 `%APPDATA%/spark-terminal/app-preferences/`；首次升级自动从旧版 localStorage 迁移，不共用可写的 Chromium 数据库。标签自定义标题仍仅属于当前窗口的会话，可在渲染进程重载后恢复。窗口位置也使用原子文件保存，最后一次保存生效。
- `electron/ApplicationShutdown.ts` 管理每个窗口所属进程的退出：窗口关闭后等待会话和输出通道回收，再退出该窗口的 Electron，其他窗口继续运行；清理及退出均有超时兜底。关闭中的页面不能阻止退出，加载失败或 15 秒仍未显示的隐藏窗口自动销毁。`%APPDATA%/spark-terminal/lifecycle.log` 记录进程、版本和退出阶段，不记录终端内容。Chromium 临时运行目录退出时尽力清理，尚被系统占用的文件在后续启动时回收。
- `electron/ProcessTreeCleanup.ts` 统一处理终端进程树回收。Windows 关闭标签或窗口时，先结束该 shell 及其后代进程，再释放 ConPTY；退出应用会等待所有回收任务（包括刚关闭标签的任务）完成，防止 Codex 等子进程残留并继续占用对话。清理按会话 PID 定位，不按程序名批量结束进程。
- 退出屏障在终端输出通道关闭后让出一次事件循环，避免在 node-pty 的关闭回调尚未退栈时拆除原生运行环境。各窗口关闭 Chromium 后台节流，窗口被其他应用遮挡时仍能处理终端输出和尺寸适配。
- `electron/shellIntegration.ts` 独立维护 shell 启动适配，PowerShell 加载原有 profile 后安装会话内的 Codex 命令函数；其他 shell 沿用原启动方式。Codex 的滚动兼容参数在 `src/shared/codex.ts` 统一维护，内容包与 shell 适配共享。
- `ui/TabScroller.ts` 独立处理标签横向滚动和全部标签菜单，`TabBar` 负责提供标签数据与激活回调。
- `core/WorkspaceManager.ts` 统一管理工作区校验与保存，`ui/WorkspaceBar.ts` 只负责输入和错误展示；主进程校验实际目录，明确路径无效时不静默回退。
- 主题是 CSS 变量 + `ThemeManager`，新增主题 = 新 CSS + 一条登记。
- preload 用 `contextBridge` 暴露最小 API，主进程永远拿不到渲染进程的 DOM。

## 📁 目录

```
terminal-app/
├── electron/                 # 主进程
│   ├── main.ts               # 入口、生命周期
│   ├── window.ts             # BrowserWindow 配置
│   ├── ptyService.ts          # node-pty 会话管理（IPC handler）
│   └── preload.ts             # contextBridge 安全桥
├── src/                      # 渲染进程
│   ├── main.ts                # 组装入口
│   ├── core/
│   │   ├── EventBus.ts        # 类型安全事件总线
│   │   └── ThemeManager.ts
│   ├── terminal/
│   │   ├── TerminalSession.ts # xterm + pty 单会话封装
│   │   └── TerminalController.ts # 多会话调度
│   ├── ui/
│   │   ├── TitleBar.ts
│   │   ├── TabBar.ts
│   │   └── StatusBar.ts
│   └── styles/
│       ├── base.css
│       └── theme-neon.css
└── electron.vite.config.ts
```

## 🚀 运行

```powershell
cd terminal-app
npm install        # node-pty 是原生模块，首次会本地编译；Windows 需要 VS Build Tools
npm run dev
```

日常启动使用 `启动-静默.vbs`、`启动-带控制台.bat` 或 `npm start`，直接加载构建产物，不启动开发服务器。源码或构建产物变化时会自动重建一次，后续启动复用缓存。

静默启动只隐藏 Node 启动器，不向 Electron GUI 程序传递 `SW_HIDE`，避免 Windows 连第一个应用窗口也隐藏。启动器等待窗口可见且渲染初始化完成的独立确认后才返回成功；启动失败或 30 秒仍未确认时记录 `launch-error.log`，清理本次失败启动的进程树并提示，不再将“进程已创建”误报为窗口已打开。真实 VBS 冷启动回归：`node tests/vbs-startup.mjs 5`，每次使用隔离配置，通过系统可见窗口句柄确认成功后正常关闭。

从源码启动的窗口，其“新窗口”入口也会检查并更新构建。修改代码后重新打开需要验证的窗口即可，其他旧窗口可以继续运行；旧窗口本身不会自动替换正在执行的代码。直接运行裸 `electron .` 不经过源码构建检查。开发服务器模式下的新窗口继续使用同一个 Vite 服务。

0.1.23 的“新窗口”会等待新进程确认窗口可见且渲染初始化成功，不再只等进程创建。等待期间的重复请求合并，启动失败则清理本次启动的进程树并显示错误。源码模式的启动器可用最多 90 秒完成构建和窗口确认，直接启动的 GUI 窗口确认上限为 30 秒；只隐藏源码构建用的 Node 启动器，不隐藏 Electron GUI。

开发调试仍使用 `npm run dev`。构建：`npm run build`；生成安装包：`npm run dist`。

Windows 安装程序输出到 `dist/SparkTerminal Setup <版本>.exe`，安装后可直接启动，无需安装 Node.js 或启动开发服务器。`dist/win-unpacked/` 是用于验证的完整应用目录，运行其中的 EXE 时需保留同目录的依赖文件。

从旧版升级到 0.1.22 时先正常退出旧版窗口一次，再启动新版，避免旧版协调进程和旧设置数据库继续被占用。之后不需要关闭所有窗口才能加载新代码。安装版 EXE 使用打包内容，修改源码后仍需重新构建安装包并使用新版 EXE，不会自动读取项目源码。Electron 每个窗口仍可能有渲染、GPU、网络等辅助进程，这不等于进程残留；判断标准是窗口关闭并完成终端回收后，其所属进程是否退出。

本次滚动与消息导航版本的安装包位于 `dist/release-0.1.24/SparkTerminal Setup 0.1.24.exe`，免安装验证入口为 `dist/release-0.1.24/win-unpacked/SparkTerminal.exe`。正在运行的旧版不会自动更新，需从新版入口启动后验证。

## ⌨️ 快捷键

点击状态栏的“快捷键”、在设置里选择“查看全部快捷键”，或按 `F1` 打开完整列表。列表支持搜索操作、全部备用组合键及生效范围，从统一快捷键配置生成；按 `Esc` 关闭并恢复输入焦点。

| 快捷键 | 作用 |
|---|---|
| `Ctrl + =` / `Ctrl + -` / `Ctrl + 0` | 放大 / 缩小 / 复位字体 |
| `Ctrl + 滚轮` | 缩放字体 |
| `Ctrl + Shift + T` | 新建标签 |
| `Ctrl + Shift + N` | 新建独立窗口 |
| `Ctrl + Shift + J` | 打开 / 关闭已发送消息列表 |
| `Ctrl + Shift + W` | 关闭当前标签 |
| `Ctrl + Tab` / `Ctrl + Shift + Tab` | 切换标签 |
| `Ctrl + Shift + A` | 显示全部标签菜单 |
| `F2` | 重命名当前标签（也可双击标签标题） |
| `F1` | 打开 / 关闭快捷键列表 |
| `Ctrl + C` | 有选中则复制，无选中则发送 ETX 中断当前命令 |
| `Ctrl + Z` | 撤销未发送文字：PowerShell 使用 PSReadLine 原生撤销，Codex 内容包使用下方独立输入框 |
| `Ctrl + A` | 独立输入框全选文字；Codex 原生输入区打开已全选完整草稿的编辑层 |
| `Enter` / `Ctrl + Enter` / `Esc` | Codex 编辑层内确认并返回原生输入区 / 确认 / 取消；Shift+Enter 换行 |
| `Ctrl + Y` / `Ctrl + Shift + Z` | 重做未发送文字 |
| `Ctrl + Shift + E` | 显示 / 隐藏当前标签的独立输入框 |
| `Ctrl + Shift + B` | 展开 / 收起工作区与内容包栏 |
| `Enter` / `Shift + Enter` | 独立输入框内发送 / 换行 |
| `Ctrl + V` / `Ctrl + Shift + V` | 粘贴文字或截图；独立输入框还支持视频文件；在终端粘贴截图时自动打开独立输入框 |

内置 Codex 内容包完成初始注入后默认保留原生终端输入，不自动打开独立输入框，让左右方向键、`Shift+左箭头` 等按键继续由 Codex 处理，包括会话列表、返回和排队消息编辑等原生交互，具体功能取决于 Codex 版本及运行状态。需要本地编辑长消息或截图时，按 `Ctrl+Shift+E` 打开独立输入框。草稿在本地编辑，发送时与内容包共用完整草稿传输组件，确认 Codex 恢复输入后才单独提交回车；切换标签保留各自草稿。发送中显示忙碌状态并暂停输入模式切换；原生输入区已有草稿时保留两边内容并提示处理，不覆盖或盲目追加发送。未启用完整草稿接口的 Codex 不发送多行内容。点击“终端输入”或再按 `Ctrl+Shift+E` 返回 Codex 原生交互。直接在 Codex 原生终端输入区域键入的文字仍由 Codex 自身管理，不具备本地草稿的撤销能力；已发送的内容不属于撤销范围。

滚动适配只添加 `--no-alt-screen` 和 `-c tui.fullscreen_transcript=false`，不再添加 `-c tui.alternate_screen=never`。Codex CLI 0.166 会因后者退回 embedded 模式，失去依赖共享后台服务的左方向键会话列表。`--no-alt-screen` 已能禁用备用屏幕，无需重复覆盖。Windows 管理员运行、显式 `--no-daemon` 或其他不兼容的 `-c` 参数也可能禁用共享服务；应按 Codex 的启动提示处理，不能仅通过终端按键转发恢复。

内置内容包使用 `inputTransport: 'codex-editor'`，由独立的 `NativeDraftTransfer` 组件通过 Codex 外部编辑接口传递完整 UTF-8 草稿，不把多行内容模拟为控制台按键。收到文件保存确认、辅助进程结束及 Codex 恢复输入界面的重绘后，才单独发送一次回车。已有未发送草稿时停止注入，不覆盖用户内容；接口不支持、保存失败或超时时明确报错，不退回可能丢字的粘贴方式。其他应用的内容包仍可使用默认 `paste` 传输。已通过 Codex CLI 0.165.0 读回比对内置全文及长中文、空行、emoji 草稿。

外部编辑辅助程序现在通过 Electron 自带的 Node 模式执行独立脚本，不启动 Chromium、不等待图形环境就绪，也不依赖系统安装 Node。`ELECTRON_RUN_AS_NODE` 仅在临时启动脚本的子进程内生效，不影响终端或 Codex；脚本随窗口退出清理。看到 `Save and close external editor to continue.` 表示 Codex 正在等外部编辑完成：自动注入应自行返回；手动打开“编辑 Codex 输入”时需在对话框确认或取消。长时间停住时不要连续重发或关闭整个终端，应先取消当前发送并保留草稿，检查编辑辅助进程。修复前已经打开的终端建议在任务结束后重新打开，以使用新的辅助程序。

Codex 刚开启整段粘贴或显示输入框时，仍可能处于启动加载阶段。0.1.21 将启动保护和日常发送分开：手动输入框、已运行 Codex 中的内容包直接使用完整草稿接口，不等待 `OSC 7501 state=idle`，任务运行中或状态通知缺失也可发送。只有内容包需要从命令行启动 Codex 时才等待启动输入区就绪。完整草稿收到保存确认、编辑进程退出和输入界面恢复后立即发送，不再追加固定延时，也不会拆分长文本或盲目重发 Ctrl+G。实际传输耗时取决于本机；Codex 冷启动和模型响应不属于即时发送承诺。

点击内容包按钮默认复用当前标签：停在空闲 PowerShell 时在该标签启动 Codex 后注入，已进入受支持的 Codex 时直接注入，不重复执行启动命令。只有没有可用标签或当前终端已退出时才创建标签；需要独立会话时先手动新建标签或窗口。现有标签保留自己的工作目录，仅创建标签时才使用工作区或内容包默认目录。注入期间禁用按钮和包选择，独立状态条显示进度并提供取消，不向 Codex 输出区写入错误。切换标签不会改变注入目标；手动编辑原终端会停止后续自动操作。取消不回滚已完成的外部草稿保存，重试前应检查原生输入区。保存确认、编辑进程关闭和终端重绘可按任意顺序到达；超时错误会注明停在哪一阶段。设置面板内按 Esc 关闭，相关快捷键均列在 F1 面板中。

内容包全文成功发送后，工作区与内容包栏自动收起，成功提示约 2.2 秒后自动消失；失败、取消、工作区有错误或存在尚未应用的目录修改时不自动收起。标题栏的面板图标或 `Ctrl+Shift+B` 可随时重新展开，路径与内容包选择保留，快捷键也列在 F1 中。后台标签完成注入不会收起其他标签当前正在使用的工具栏。

在本应用新建的 PowerShell 会话中运行 `codex`，原生输入区按 `Ctrl+A` 会通过 Codex 的外部编辑接口打开编辑层，并全选完整的未发送文字。可复制、删除、替换、撤销和重做，多行或折行内容均保留；Enter 或“确认”把改动交回原来的 Codex 输入区，随后在原生输入区回车发送。Esc 或“取消”保留原稿。此功能不会全选历史输出，也不会自动发送消息。适配使用独立的草稿传输、编辑界面和统一快捷键配置，只在会话内临时替换 Codex 的 VISUAL 编辑器，退出 Codex 后恢复原值；已有自定义 codex 函数或别名仍保持不变。当前验证版本为 Codex CLI 0.164.0。

截图完成后选择复制图片，在独立输入框按 `Ctrl+V`，出现缩略图后可直接回车发送，也可先输入说明。支持纯图片和多图消息；点击缩略图查看原图，点击右上角 × 移除。在终端区域粘贴截图也会自动打开草稿。图片读取完成前回车会等待附件就绪；读取或发送失败保留草稿并显示原因。

在资源管理器中复制一个或多个视频文件（如 MP4、MOV、WebM、MKV），在独立输入框按 `Ctrl+V`。点击文件名可播放预览，无法解码时仍可发送。发送给 Codex / Gemini 的是带引号的本地路径，不是上传视频；能否分析取决于目标工具的文件访问权限和解码能力。请保留原文件，移除附件不会删除原件。没有本地路径的剪贴板视频每个最多 32 MiB，发送后缓存保留至窗口关闭。复制链接或路径文字仍按文字粘贴。

终端右键“粘贴”与快捷键共用截图和文字粘贴入口。菜单支持方向键、Home、End、Enter、Space 和 Esc，键位仍由统一快捷键配置维护并显示在 F1 列表中；关闭菜单后恢复原来的输入焦点。截图预览在切换标签、隐藏输入框或移除附件后取消，避免后台异步加载抢占当前操作。查找切换标签时同步搜索目标并清除旧高亮，无匹配时显示结果，查找栏按钮上也可按 Esc 关闭。

当前图片发送适配 Codex CLI（已验证 0.164.0），直接运行 `codex` 和内容包启动均可。仅向已识别且启用整段粘贴的 Codex 会话发送图片；PowerShell 等普通 shell 会保留草稿并提示。单张截图最大 32 MiB，缓存为本机临时 PNG；移除未发送截图立即删除缓存，已发送截图保留到所属窗口关闭，避免 Codex 读取时文件已丢失。截图必须复制为图片，复制图片文件名或链接仍按文字粘贴。

窗口缩放、字号和输入框高度变化由每个会话的 `TerminalLayout` 统一合帧处理，并同步终端实际行列数。阅读历史时通过 xterm 行标记保留位置，位于最新输出时继续跟随底部；隐藏标签不按不可见尺寸重排，重新显示后再适配可用空间。
终端不再为每个标签创建 WebGL 上下文和字形纹理；切回窗口或恢复可见时由 `TerminalLayout` 合帧重绘，保留终端进程、输入和历史阅读位置。应用其余界面的 Chromium 硬件加速保持原状，此调整不代表禁用整个应用的 GPU。
应用输入框与终端输入模式切换时，在隐藏输入框和切换焦点之前记录当前阅读位置，继续由 `TerminalLayout` 调整尺寸并恢复位置；恢复输入焦点不触发浏览器自动滚动。鼠标按钮和快捷键共用同一条切换流程。
工作区收起/展开、内容包进度与完成提示、错误显示/清除、查找栏和截图附件行共享 `core/LayoutChanges` 的变更前通知。各会话由 `TerminalLayout` 统一保存并恢复阅读位置，覆盖异步焦点滚动和多帧尺寸变化，不由各 UI 分别维护滚动逻辑；用户滚轮、拖动滚动条和实际搜索匹配优先，不会被位置恢复覆盖。隐藏标签保留自己的位置，切回窗口或标签后再适配。
主进程在创建和恢复会话时传递 ConPTY 后端及 Windows 构建号，xterm 根据兼容信息处理窗口拉高后的重绘，避免把已进入历史区的文本重新拉入屏幕并覆盖。
每批 PTY 输出在解析前也记录阅读位置，覆盖没有窗口尺寸变化时 Codex 的清屏、分批重放和原生界面重绘；位于底部时继续跟随最新内容，阅读历史时定位原来的文本。用户主动滚动、搜索或向 Codex 发送按键时立即释放旧位置，避免把会话列表等新界面拉回旧历史。

0.1.24 在拖动滑块的每一次移动前释放输出捕获的旧位置，避免 Codex 持续输出把拖动拉回中途位置。普通缓冲区有历史时，鼠标滚轮同步滚动本地历史，不向 TUI 上报鼠标滚轮，也不等待异步 DOM 滚动后再更新位置；备用屏幕程序沿用原有鼠标行为，Ctrl+滚轮仍只缩放。

底部状态栏的列表图标或 `Ctrl+Shift+J` 打开“已发送消息”，可按内容搜索或输入 `#3` 精确选择第 3 条。上下键浏览，Enter 跳转；点击消息后定位并高亮所在行，不向 Codex 发送按键。旁边的向下图标回到最新输出并恢复跟随。列表不改变终端尺寸，各标签独立，支持 Codex 原生输入、应用输入框、内容包和恢复后已显示的历史消息。索引来自当前普通终端缓冲区中 Codex 的 `›` 消息行，排除当前未发送的输入；不是读取私有会话数据库，也不是永久历史存储。最多保留现有 50,000 行终端缓冲范围，淘汰或清除的消息不再列出，序号按当前保留的历史重新计算。CLI 界面格式改变时需更新消息行识别。

> 注：刻意保留 `Ctrl+W` 给终端 readline（删除前一单词），未拦截。
> 底层 pty 在 Windows 上优先用 node-pty 自带的 `conpty.dll`（VS Code 同款），加载失败自动回退系统 ConPTY。

## Codex 回归测试隔离

所有 Electron 回归入口共用 `tests/codex-test-home.mjs`，为实际启动的 Codex 设置独立临时 `CODEX_HOME`、SQLite 与日志目录，不复制日常认证或配置。真实 CLI 的发送测试只连接本机模拟服务；草稿测试默认没有可用后端，误发送也不会访问正式模型。启动命令会检查 PowerShell 中的隔离环境，隔离失效时拒绝启动，不退回用户目录。

测试验证完整会话写入临时目录、正常配置校验值不变，并在测试进程退出后清理临时状态。隔离组件的正反向单元测试包含在 `npm test`。运行示例：`node tests/packaged-lifecycle.mjs node_modules/electron/dist/electron.exe --source --codex-send --windows-powershell --skip-screenshots`。
原生按键回归可加 `--keyboard`：通过 Chromium 真实键盘事件、xterm 和 ConPTY 验证方向键与 `Shift+左箭头` 的 Codex 排队消息编辑，模型请求仅发送到本机模拟服务。加 `--chat-list` 时另启隔离的本机 app-server，通过真实 Codex 界面验证左键打开会话列表、右键返回，然后检查长输出下的底部和历史阅读位置。

独立窗口回归：`node tests/packaged-lifecycle.mjs node_modules/electron/dist/electron.exe --source --legacy-settings --rebuild-source --prevent-close`，验证旧设置迁移、旧窗口运行期间的新窗口自动构建、各主进程和终端进程树独立退出，以及全部关闭后重新启动的设置恢复。新窗口必须有实际的 Windows 可见窗口句柄，并额外验证不启用调试端口的普通启动和退出。安装包验证将可执行文件替换为对应的 `SparkTerminal.exe` 并去掉 `--source --legacy-settings --rebuild-source`。

真实 Codex 滚动与消息导航回归：`node tests/packaged-lifecycle.mjs node_modules/electron/dist/electron.exe --source --codex-scroll --prevent-close`。独立测试配置只连接本机模拟模型，依次发送 5 条消息，在任务运行时通过真实鼠标事件验证连续滑块拖动、滚轮、消息跳转和 640/1280px 布局。测试临时路径较长，使用 `--no-daemon` 避开 Windows Unix socket 路径上限，不修改正式启动参数。

## 🔌 扩展点

1. **新主题**：在 `src/core/ThemeManager.ts` 的 `THEMES` 加一条，在 `src/styles/` 加个 css，UI 代码零改。
2. **新 shell（git bash / WSL / Cygwin）**：主进程 `electron/ptyService.ts` 的 `detectDefaultShell()` 加候选路径即可。
3. **新 addon**（选中即复制、分屏、查询、图片预览）：在 `TerminalSession` 构造函数里 `this.term.loadAddon(new XxxAddon())`。
4. **新 UI 面板**：订阅 `bus.on('session:created' | 'zoom:changed' | ...)`，无需改动 Controller。
5. **新快捷键**：在 `src/shortcuts/bindings.ts` 增加命令键位，通过 `registerShortcut()` 注册处理函数及作用域；注册会返回注销函数，临时组件销毁时调用它。菜单的快捷键提示通过 `shortcutLabel()` 从同一张表读取。
6. **新内容包**：在 `src/presets/builtin.ts` 增加配置，按需设置 `inputEditor: true` 使用独立草稿输入；多行提交要求目标应用支持整段粘贴。

## 实例管理器

### P4Lab 审查监听

管理器顶部的天线图标打开监听面板。加入指定 P4Lab 请求编号或审查链接后，用「监听」开关手动启停；默认 60 秒，允许 30 至 3600 秒。默认关闭，重启管理器不自动恢复；关闭面板不停止，关闭所属管理器窗口会停止。多个管理器只允许一个监听实例。

只读查询 P4Lab 状态、审批和节点结果，再按最新 `review_id` / `patch_id` 读取 AI Markdown；同轮正文改变也会记录，旧轮报告不会当作新结论。节点 `PASSED` 的入队回执不等于 AI 审查通过。状态和最近 100 条变化记录保存在 `%APPDATA%/spark-terminal/review-monitor/state.json`，仅本机使用；这是带代码审查内容的本地资料，不是云端通知。

读取凭据来自本机用户环境变量 `P4LAB_TOKEN`，仅需 Read 权限，不写入共享偏好、不传给 Markdown 服务、不显示令牌。管理器进程持续运行、设备在线且不休眠时才轮询；网络恢复后读取当前快照，不保证捕获每个短暂中间态。监听开关本身不会唤醒 AI。

「原终端派单」绑定明确请求、原 CL、需求单、工作目录、精确 Spark 实例/标签及原 Codex 线程；与下述另起 AI 模式互斥。启用时立即读取当前报告，将待评估报告入队，不等待下一次状态变化；实际逐项评估由原 AI 执行。完整 AI 报告有待评估问题时，等待原线程日志证明空闲、终端任务标识/预览稳定，再用已有完整草稿注入通道发送一次。预览中的单号滚走时，可用同一线程、同一 cwd 的最新原生 task_complete 完成正文中的精确单号或 CL 佐证；不扫描其他线程，不用旧完成轮次、工具输出或不相关任务替代。预览稳定后主动复查并派发，不额外等待一个轮询周期。忙时排队，不覆盖用户草稿，不广播、不改派其他终端；送达未知停止，不自动重发。原 AI 收到任务后自动核实并最小修复确认缺陷、验证和归档，不只给建议或再次等待确认；非豁免锁、并改、权限/证据缺失或业务歧义等真实阻碍才停止并回报。写入前仍须重验线程 ID、最新 patch/报告及原单文件/P4 冲突，不能仅凭管理器 busy=false 判定安全。无需监听全程独占工作区，但同文件并改仍会阻塞。

派单状态直接显示目标终端名、窗口进程号、标签及线程短 ID，悬停可看完整身份。下拉目标随在线实例刷新；状态只附加该绑定的任务进度。新启用记录保存 activation 的来源（管理器或 CLI）和时点；CLI 仅在实际继承 SPARK_INSTANCE_ID / SPARK_SESSION_ID / CODEX_THREAD_ID 时记录发起方身份，显式指定的接收终端不能冒充发起方。历史绑定或未继承来源终端信息的调用仍明确为未记录，不猜补。

原终端的「更新原 shelf 并再次提审」单独授权；实际修复、验证、真实归档及本地审查后才精确更新原 shelf。CL 描述只写业务改动及本单官方提审标记；核验上传后按精确清单 revert -k，保留本地内容与完整 shelf，P4V 仅显示 Shelved Files。新 CLI 计划由平台在 Review 通过后自动入库，管理器不主动调用 submit/approve；旧人工计划不自动切换。每 patch 一次、每请求最多三轮。同轮已完成、非空、有摘要的 AI Markdown 不按结论类型过滤，IMPORTANT、WARN、未知值及正文含问题的 PASSED 都先派给 Agent 判断。只有明确无问题、无问题标记且无待关注项才跳过，管理器显示并去重记录「AI 审查通过，无需回修」；常规测试建议本身不算问题。编译失败、人审评论仍不是独立派单来源。Agent 区分真实缺陷、覆盖建议及证据缺失，没有成立的修改点就回报 no_action 并等待。执行回执只代表原 AI 自述，远端新 patch/审批另行核验。

派单状态和任务/结果文件在本机 `review-monitor/dispatch.json`、`review-monitor/dispatch-runs/`。停止监听/派单会取消未发送队列，重启不自动恢复；本人明确重新启用后，只重排已知未发送且仍匹配当前报告的任务。重启时处于 sending 的任务按送达未知处理，禁止重发；旧版本来源不明的 paused 记录也不猜补重发。已送入原 AI 的消息无法撤回，停止开关不会强杀用户的原会话，需到该终端另行停止执行。关闭管理器前留意已发送任务。`npm run test:review-dispatch` 使用隔离 Spark、本地原生日志 fixture 和假 Codex composer 验证预览丢单号后的完整注入及草稿保护，不是生产回修验收。

回修取证及本地写入沿用 A1 公共仓记的「用户授权的 P4Lab 锁例外」，不把核实后的指定工具 opened/锁当作人工并改。控制器仅在原 user/client 匹配、fstat 所有占用/锁持有者完整且精确匹配时豁免本地预检，原会话包同样明确此边界；其他/混合/不明持有者仍阻塞。不得解服务端锁或改锁工作区。未取得原 CL opened 的修改只在本地，上传仍须原 CL opened、无锁/冲突及原摘要核验，不能因本地豁免而宣称已进 shelf。

既有 blocked 只在本人明确要求后接续。对本机 `scripts/review-automation.mjs` 输入 `{"type":"dispatch-retry-blocked","jobId":"精确原任务 UUID"}`，控制器验证真实 blocked 回执、同 CR/patch/digest、平台策略及原线程空闲，新建带 retryOf 的任务，原记录不覆盖。同命令幂等，仍经稳定预览/草稿保护；成功、送达未知或报告变化不重发，接续计入三次预算。轮询或重新 arm 不会自动接续 blocked，不恢复无关暂停任务。

「自动回修」独立绑定一个已监听请求、需求单、原 pending CL 和工作目录，必须确认回修期间工作区不并行写入。授权后，沿用上述报告内容判断，不按结论类型过滤；控制器重验 owner/client、pending、完整 shelf、本地摘要、head/have 和 opened/锁，再创建 `A1 自动化` 分组的新独立终端 `A1 Review 回修 #请求号 ...`，不向现有工作标签或全部实例发命令。当前自动模式只接受不超过 100 个 add/edit 文件，本地须已和原 shelf 对齐；删除/移动、需扩大业务文件范围、并发或锁、证据不完整则停止，不自动取回覆盖文件。Codex 使用现有账号和配置、workspace-write 沙箱；独立只读 Codex 复审最终改动。权限不足不提升为无沙箱执行。

「更新原 shelf 并再次提审」另行勾选，绑定并重验本单 `canAutoSubmit` 和唯一原提审标记；新 CLI 计划默认 `[check @ouye]` / `canAutoSubmit=true`，不额外强制邀请 Review，不再要求关闭自动入库。修复、实际验证及归档完成、独立复审通过并确认快照未漂移后，才经项目 P4 包装器精确 `shelve -f` 更新子集，保留 shelf-only 文件，回查上传摘要及新 patch。此操作会触发服务端提审 Hook，不主动调用 submit 或 approve；后续交平台。上传前重查仍在 REVIEWING/VERIFYING；SUBMITTABLE、SUBMITTING 或已入库立即停止旧 CL 回修。独立 AI 报告不保证是平台门禁，平台可能先入库，不对此加人工卡点。只读 P4Lab token 不需升级为 Write；上传使用本人现有 P4 权限。没有上传授权时修复留在原 CL。

每请求最多 3 轮，每 patch 仅派发一次；上传超时、新 patch 未确认、输入送达未知或回修阻塞均停止，不盲目重试。关闭监听或管理器同时取消本管理器授权，给其运行中的回修写停止标记，终止 AI 子进程，保留已完成改动；已发送的 P4 操作不能撤回，需回查。重开不恢复授权或暂停任务。任务、回执及 JSONL 执行记录在 `%APPDATA%/spark-terminal/review-monitor/runs/`，含代码/报告资料但不保存 token；当前不发外部通知。已入库/暂停请求、明确无问题的报告不会启动回修，PASSED 本身不构成跳过依据。真实项目首轮修复与重新提审尚需适用任务验收，不能用模拟测试替代。

双击根目录的 `启动-实例管理器.vbs`，或运行 `npm run manager`。也可以点击终端窗口右上角的实例管理器图标。管理器本身不创建终端，每个终端窗口仍然是独立进程。

- **集中管理**：实时查看实例、分组、工作目录、进程号、终端标签和所选标签的真实输出摘要；支持搜索、网格/列表视图、重命名、分组、定位和关闭实例。
- **窗口辨认**：管理器中的实例色条与终端窗口外轮廓、标题栏色标保持一致；两边都显示 `窗口 #进程号`，同名实例也可区分。点击“定位终端”会恢复并置前对应窗口、切换到管理器选定的标签，并显示 4 秒定位提示和加粗轮廓，不发送按键、内容或打开草稿编辑器。实例改名后窗口标题与任务栏同步更新；颜色在该实例存活期间保持不变，重新打开的窗口是新实例。颜色只作辅助识别，仍可用编号和定位按钮确认目标。旧窗口需结束当前任务后重开，才能显示新增色标和定位提示。
- **启动设置**：顶部“启动设置”可手动添加、编辑和移除常用目录，也可浏览文件夹；目录带名称，创建实例时可直接下拉选择。实例默认配置保存数量、名称前缀、目录、分组和初始化内容包，重启后保留。最多保存 50 个常用目录，重复路径会提示合并；删除常用目录不修改已经保存的实例目录或启动组合。
- **批量打开**：自动带入默认配置，每批 1 至 12 个实例，设置一次目录、分组和初始化内容包后，修改数量即可直接打开同配置实例，无需先生成逐行配置。“保存为默认”供下次复用；临时修改不会自动覆盖默认设置。需要不同参数时展开“逐个调整”，支持复制、添加和移除配置，再保存为启动组合。创建实例后按内容包配置启动应用，等待输入区就绪再注入完整文本，并遵守自动提交选项。实例列表显示初始化进度、完成或失败原因，页面重载不会重复初始化。保存的组合保留各实例参数和内容包选择，可以一键再次启动。无效目录或已删除的内容包会明确失败，不会静默换到其它目录或跳过初始化。
- **批量发送**：向所选实例或全部在线实例发送文本或内容包。每个实例可以选择一个目标标签；自动提交可关闭。原文保留在管理器中，发送后不会清空。
- **内容包**：管理器顶部“内容包”入口支持新建、编辑、复制和删除；默认新包启动 Codex 后发送初始化内容，也可选择仅注入文本或自定义启动命令。可设置名称、说明、正文、默认工作目录和自动提交；内置包可复制后修改。编辑区“将文本保存为内容包”仍可快捷保存。自定义内容包、常用目录、实例默认配置和启动组合保存在本机共享设置中（总量上限 200 万字符，单包正文最多 20 万字符），已打开终端的内容包列表同步更新。默认配置或启动组合引用的包须先更换后才能删除。
- **结果与取消**：逐实例显示排队、发送中、成功、失败和取消结果；可停止后续发送、仅重试明确失败项。超时、连接中断等“结果未知”不进入失败重试，避免重复执行。已送入终端的内容无法撤回；成功仅表示输入已送达/提交，不代表终端命令或 AI 任务已经执行成功。

发送时会固定目标标签 ID。之后即使切换标签，也不会改发到其它标签；目标关闭或退出会明确失败。多行文本仍受原有整段粘贴保护，Codex 继续使用完整草稿传输接口。关闭管理器不会关闭终端，关闭一个实例也不会影响其它实例。

管理通道使用本机命名管道、随机令牌和独立实例注册文件，不开放 HTTP 监听端口。实例退出后移除注册，崩溃遗留的注册会在后续发现时清理。管理器只显示同一用户数据目录下、运行此版本管理通道的实例。**升级前已经运行的旧窗口需要在任务结束后重新打开，才能接入；不会强制重启或中断旧窗口。** 工作目录显示终端创建时的目录，不追踪 shell 内后续的 `cd`。

验证命令：`npm run typecheck`、`npm test`、`npm run build`、`npm run test:manager`。管理器端到端测试使用隔离的临时用户目录和真实 PowerShell/PTY，不调用模型；截图输出到 `out/manager-verification/`。
