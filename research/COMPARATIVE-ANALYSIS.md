# 六个同类项目对比研究

> 研究对象：`yuxino/Mimi`、`niyongsheng/AudioScript`、`BanTanger/Transly`、`Jane479/LiveSubtitleTranslator`、`yal7chen/live-bilingual-translator`、`oldxukaiming/wechat-translate`
> 参照基准：父项目 `Oreo0614/dsh-realtime-subtitles`（本仓库，MIT）
> 克隆位置：`research/repos/<repo>`（均为 `--depth 1` 浅克隆）
> 日期：2026-12-11

---

## 0. 一句话结论

这六个项目覆盖的是同一条赛道——**「把正在播放的音视频实时变成字幕」**，但技术取向分成两极：

- **Mimi** 走「云端 ASR + 大模型翻译 + 精美壳子」：六个里**唯一把流式字幕做成完整产品**的项目（云端 realtime ASR、draft/final 两档、UI 层稳定器、请求预算节流、身份配对的 reducer），但完全依赖网络与 API Key，且**没有任何本地 ASR**。
- **AudioScript** 走「全离线 + 真流式识别引擎」：工程质量最高的项目，用 sherpa-onnx 在线转写器把延迟压到 ~100 ms 级（且**不需要 VAD**），但**冷启动 1.25–2.2 s、200 ms 首字预算未达标**，且 CI 从不跑那 36 个测试模块。
- **LiveSubtitleTranslator / live-bilingual-translator / wechat-translate** 三个 Python 项目本质是**「VAD 切句 → 整句识别 → 整句翻译」**，没有 partial，延迟天然在 0.4–0.7 s 以上；但它们各自补齐了父项目缺失的功能（术语表、历史导出、全局热键、会议记录、TTS 播报、音频诊断、模型 checksum 下载）。
- **Transly** 是**数量级更大的过度工程**：56,835 行 Rust、17 道 gate、4 套代码生成器、6 个 workspace crate（父项目总共约 2.2k 行），而且它在 `research/19-realtime-viability.md` §0.6 明确写了「**实时字幕移出 v1（已定）**」——它主动放弃了实时；但它的**元规则**（「每条规则必须配一个能编译失败或让 CI 失败的执行者」）是本次研究最有价值的可迁移资产。

**父项目当前的定位处在最好的位置**（360 ms 草稿 + 双模型 faster-whisper + 独立 VAD/ASR 线程 + ~2.2k 行体积），主要缺口不是架构而是**产品面与工程门禁**：
术语表、模型下载校验、overlay 可拖动、历史/导出、全局热键、表现层防闪烁、错误词表与门禁体系。

---

## 1. 横向对比矩阵

### 1.1 基本盘

| 维度 | **Mimi** | **AudioScript** | **Transly** | **LiveSubtitle<br>Translator** | **live-bilingual<br>translator** | **wechat<br>translate** | **父项目** |
|---|---|---|---|---|---|---|---|
| 主语言 | Rust + React/TS | Rust + React/TS | Rust + React + Python | Python + PySide6 | Python + Tk | Python + Tk | JS + Python |
| 平台 | Win / macOS / Android | Win / macOS / Linux | Win / macOS / Android / Web | Windows | Windows | Windows | Windows |
| 许可 | MIT | MIT | **无 LICENSE** | MIT | **无 LICENSE** | **无 LICENSE** | MIT |
| Stars | 1154 | 517 | 0 | 0 | 1 | 0 | — |
| 提交历史 | 正常 | 正常 | **单次 squash** | 1 次 | **单次 squash** | 正常 | 正常 |
| 代码规模 | 1863 文件 | 248 文件 | 1620 文件 / 56.8k 行 Rust | 41 文件 / 2.7k 行 | 22 文件 | 28 文件 / 6.1k 行 | ~2.2k 行 |
| 打包体积 | — | — | **~162 MB**（上限 200 MB） | ~643 MB 模型 | ~3 GB 模型 | ~55 MB 内嵌二进制 | 小 |

### 1.2 能力矩阵（核心差异）

| 能力 | Mimi | AudioScript | Transly | LST | LBT | wechat | 父项目 |
|---|---|---|---|---|---|---|---|
| **流式 partial（逐字）** | ✅ 云端 | ✅ 在线转写器 | ❌ 明令禁止 | ❌ | ❌ | ❌ | ✅ 草稿 |
| **离线 ASR** | ❌ | ✅ sherpa-onnx | ✅ whisper-turbo CT2 | ✅ faster-whisper base | ✅ Zipformer | ✅ 本地可选 | ✅ base/tiny |
| **本地翻译** | ❌ | ✅ CT2 OPUS/NLLB/LMT | ✅ llama.cpp GGUF | ✅ CT2 M2M100 | ✅ OPUS-MT 双向 | ✅ 免费爬虫 | ❌ 用 Harness translator |
| **云端翻译** | ✅ 多家 | 部分 | ✅ Anthropic/Google/Azure | ✅ OpenAI 兼容 | ❌ | ✅ Bing/Google/MyMemory/OpenAI | ✅ Harness provider |
| **术语表 / Glossary** | ❌ | ❌ | ❌ | ✅ | ❌ | ❌ | ❌ |
| **历史 / 导出 SRT/TXT** | ❌ | ❌ | ✅(job) | ✅ | ✅ 会议记录 | ✅(复制) | ❌ |
| **全局热键** | ❌ | ❌ | ❌ | ✅ Win32 | ✅ 音频热键 | ✅ Win32 | ❌ |
| **点击穿透可切换** | ? | ✅ Locked/Edit | ✅ | ✅ | ✅ | 部分 | ❌ **永久穿透** |
| **自播放声音排除** | — | 设备级 | 设备级 | 设备级 | ✅ **进程级** | ✅ **进程级** | ❌ |
| **模型 sha256 校验** | — | ✅ 目录数据 | ✅ 证据链 | ✅ 逐文件 | ❌ | ❌ | ❌ **仅大小检查** |
| **多路 pipeline / 编排** | ❌ | ❌ | ✅ 6 条 / 20 路径 | ❌ | ❌ | ❌ | ❌ |
| **门禁 / CI gate** | 部分 | ⚠️ **CI 不跑测试** | ✅ 17 道 | 部分 | 硬件自检脚本 | GitHub Actions | 部分 |

### 1.3 关键数字（用于横向比延迟）

| 项目 | 首字延迟 | 稳态延迟 | ASR 引擎 | 翻译延迟 |
|---|---|---|---|---|
| Mimi | 250 ms 草稿（Turbo）/ 1 200 ms（HQ） | 草稿最小间隔 **1.5 s**（共享 1.1 s） | 云端实时（OpenAI Realtime / xAI / Gemini Live / DashScope） | 云端，Qwen-MT 为主 |
| AudioScript | **1.25–2.2 s**（模型加载） | partial ≈ 100 ms | sherpa-onnx 在线 Zipformer | OPUS-MT 单句 **70–77 ms** |
| Transly | — | **无 partial** | whisper-turbo CT2 | llama.cpp 流式 |
| LST | 384 ms 静音门 + 整句 | 384 ms + HTTP | faster-whisper base (int8, 4 threads) | 额外一次 HTTP 往返 |
| LBT | 0.40 s VAD 静音 + 整句 | 0.40 s | Zipformer 在线 + SenseVoice 复核 | CT2 beam=4 |
| wechat | **0.70 s** 静音门 | 0.70 s | Google Speech / whisper | 免费爬虫 |
| 父项目 | 360 ms 草稿周期 | 360 ms 草稿 + 270 ms 静音定稿 | faster-whisper tiny 草稿 / base 定稿 | 1 次 HTTP |

> 父项目的草稿机制在**感知延迟**上已经优于除 AudioScript 外的所有项目，且不依赖 sherpa-onnx。
> 唯一比父项目「更不抖」的是 Mimi——但它靠的是 **UI 层稳定器（`useStableText`）+ 250 ms 草稿延迟 + 请求预算节流**，而不是更快的模型。

### 1.4 父项目当前定位（评分卡）

父项目 = `Oreo0614/dsh-realtime-subtitles`，MIT，~2.2k 行（`index.js` 1001 + `client.js` ~900 + `engine/engine.py` 843）。
形态：**DeepSeek Harness 插件**（Host 进程 + Python 引擎 + SSE 网页面板 + Tk overlay），Windows-only。

| 维度 | 父项目 | 六项目里最好的是 | 差距 |
|---|---|---|---|
| **实时性** | ✅ 360 ms 草稿 + 270 ms 静音定稿 | AudioScript（~100 ms partial，不需 VAD） | 中；可换 sherpa-onnx 提上来 |
| **离线可用** | ✅ 双模型本地 ASR | AudioScript / Transly / LST / LBT | **父项目领先**：翻译也走 Harness provider，可离线 |
| **翻译质量** | ⚠️ 依赖 Harness translator（bing/google + LLM 兜底） | Mini（Qwen-MT + 场景提示）/ LST（术语表 + 场景预设） | 大：缺术语表、缺场景提示 |
| **防闪烁** | ⚠️ 业务层「译文只能变长」 | Mimi（表现层 `useStableText`，含非重置上限） | 中：规则语义有洞 |
| **离线翻译** | ❌ 无 | AudioScript（CT2 OPUS/NLLB/LMT） | 大：这是「离线」的最后一块拼图 |
| **术语表** | ❌ | LST（双保险：输出替换 + 提示词注入） | **最大产品缺口** |
| **导出/历史** | ❌ | LST（SRT/TXT）/ LBT（会议记录） | 大 |
| **热键** | ❌ | LST（Win32 RegisterHotKey） | 中 |
| **overlay 可拖动** | ❌ **永久点击穿透** | LST（可锁定）/ AudioScript（Locked/Edit） | **功能性缺陷** |
| **模型下载可信度** | ❌ 只查最小体积 | LST（sha256 + 钉 commit + 续传 + 跨进程锁） | **最大技术债** |
| **音频自排除** | ❌ 设备级 | LBT / wechat（进程级 EXCLUDE_TREE） | 中（未来做 TTS 才需要） |
| **诊断能力** | ❌ 无 | wechat（音频诊断）/ Mimi（内容零留存报告） | 中 |
| **门禁/CI** | 部分 | Transly（17 道 gate + 单一入口 + self-test） | **元规则层面差距最大** |
| **代码体积** | **~2.2k 行，最小** | Transly（56.8k 行 Rust） | ✅ 父项目领先 |

**一句话**：父项目的**内核（实时流式字幕）比这六个项目里的五个都强**，缺的是**外围产品面**与**工程门禁**。最划算的投入顺序是：**术语表 → 模型校验 → overlay 可拖 → 导出/热键 → 表现层防闪烁 → 门禁体系**。

---

## 2. 逐项目深度分析

### 2.1 Mimi（yuxino/Mimi）——云端流式的天花板

**架构**：四层，CI 强制分层。

| 层 | 内容 | 约束 |
|---|---|---|
| `shared/mimi-core/` | 纯 Rust，**不依赖 `tauri`**（不变量 #1）：`subtitle_reducer.rs`、`live_pair_aligner.rs`、`translation_policy.rs`、`openai_transcript_committer.rs`、`models.rs`、`bridge.rs` | 可跨端复用 |
| `shared/mimi-runtime/` | 可移植 Rust：采集无关的 clients（`{realtime,recognition,translation,pipeline}`）、protocols、字幕策略（`subtitle_reducer / preview_pacing / committer / transcript_progress`） | 不含平台采集 |
| `src-tauri/src/` | 仅桌面：`audio/`（采集）、`clients/`、`session_manager/`、`settings_store/`、`windows/`（overlay）、`core/` | `session_manager/` 是唯一编排者 |
| `android/` | 177 个 Kotlin 文件，经 `shared/mimi-android-jni`（`exchangeRaw` JSON-in/JSON-out，`MAX_INPUT_BYTES = 8MB`、`MAX_STATE_BYTES = 2MB`）调 Rust | 与桌面共享 core/runtime |

数据流：`采集 → 发送队列（shared/mimi-runtime/src/audio/send_pipeline.rs）→ 供应商客户端 → 字幕 reducer → 快照 → UI`。
前端 React 19 + zustand（`src/lib/store.ts`），**走 Tauri IPC 事件而非 SSE**（`session-state` / `settings-changed`，`src/lib/ipc.ts:311`）。

**它做对的**

1. **两档 draft/final 延迟 + 不重置的最大等待计时器**
   Turbo 模式：稳定草稿延迟 **250 ms**、最大等待 **1 000 ms**、未完成提交阈值 12 字；HighQuality：**1 200 / 4 500 ms**、20 字（`clients/translation/translation_client.rs:388-430`）。
   `clients/pipeline/high_quality_client/preview.rs:16-70`：`schedule_draft_finalization` 会**中止上一个稳定计时器**，但另起一个**不重置的最大计时器**——也就是说「持续说话」不会让草稿永远卡住。

2. **⭐ 不要因为草稿变了就取消在途请求**（本次研究里最实用的一条）
   ```rust
   if inner.preview_http_pending.is_some() {
       // A draft revision is not an utterance boundary. Cancelling an
       // already-started request on each revision starves fast speech.
       let replaced = inner.pending_preview_revision.replace(revision).is_some();
   ```
   （`clients/pipeline/high_quality_client/preview.rs:187-195`）
   **含义**：父项目每 360 ms 就会产生一个新草稿，如果每次都取消在途翻译，快速语流下**每一次请求都会被饿死**。父项目目前的做法（`index.js:674-739` 的 `pumpPartialTranslation` + `partialTranslationSlots >= 1`）实际上已经在做类似的事，但**没有把「排队而非取消」写成显式规则**，也没有对应的防饿死保证。

3. **⭐ 按 token 预算节流，而不是固定间隔**
   `core/subtitles/preview_pacing.rs:8-14`：
   `MIN_PREVIEW_REQUEST_SPACING = 1500ms`、`MAX = 8s`、`REVISION_REFRESH_SPACING = 5s`、`RATE_LIMIT_PREVIEW_PAUSE = 30s`、`MIN_SHARED_REQUEST_SPACING = 1100ms`、`SHARED_UNITS_PER_SECOND = 450`、`REQUEST_OVERHEAD_UNITS = 512`。
   ASCII 计 ¼ 单位、CJK 计 1 单位；**指纹忽略标点抖动、但保留词/数字边界**（改了词就作废预算）。

4. **⭐ draft/final 用「事件类型 + 身份配对」，绝不用文本匹配**
   `shared/mimi-core/src/models.rs:217` 的 `SubtitleEvent`：
   `SourceDraft / SourceFinal / SourceUtteranceDraft / SourceUtteranceFinal / TranslationDraft / TranslationFinal / PreviewPair / FinalPair / IdentifiedFinalPair`。
   `shared/mimi-core/src/subtitle_reducer.rs:489` 按**供应商给的 utterance 身份**配对，不按文本。
   👉 **原因**：按文本配对在「歌词重复」时会错配——这正是 Mimi 自己踩过的坑。

5. **⭐ 防闪烁放在表现层，不放后端**
   `src/windows/overlay/timeline/animation.ts:61` 的 `useStableText(text, settleMs, maxWaitMs)`：安静 `settleMs` 后推进，且**即使持续流式也至少每 `maxWaitMs` 推进一次**（非重置上限）。
   源文通道 180 / 750 ms；译文通道 400 / 1500 ms（流式供应商 100 / 250 ms）；**已定稿/最终文本绕过延迟**。
   👉 对比父项目：父项目的防闪烁规则写在**业务层**（`index.js:711`「译文长度不能变短」），语义上是在用「不更新」代替「延迟显示」，遇到「译文变短」就会卡住旧译文。

6. **有界 final 队列 + 入队截止时间**
   `shared/mimi-core/src/translation_policy.rs:7-10`：
   `MAX_FINAL_QUEUE_DEPTH = 3`、`FINAL_DEADLINE_MS = 45_000`、`MAX_TRANSLATION_ATTEMPTS = 3`、`FINISH_DRAIN_TIMEOUT_MS = 3_000`。
   溢出 → `translation_backlog_overflow` → **重连**（`clients/pipeline/high_quality_client/final_translation.rs:74-97`）。

7. **重试分类 + 有上限的指数退避**
   `translation_policy.rs`：`Permanent | Temporary | RateLimited`；429 → RateLimited；408/5xx → Temporary；
   `Temporary = min(8000, 600 << n)`，`RateLimited = min(8000, 4000 << n)`；限流时预览暂停 30 s；恢复延迟 600 ms / 8 s。

8. **⭐ 内容零留存的诊断纪律**
   `core/diagnostics/support_diagnostics.rs:1-2`：
   > 「一个固定的、无内容的技术支持快照。**绝不接受日志、端点 URL、配置/设备名、路径、凭据或字幕内容作为输入**。」
   支持报告上限 16 KiB、`RECOVERY_ATTEMPTS = 4`；`pipeline_log!` 宏把所有诊断门在 `MIMI_PIPELINE_DIAGNOSTICS != "0"` 后面，且**只记数量/长度/耗时**（`core/diagnostics/latency.rs:1-24`，例如 `"audio3 asr fallback final length={}"`）。
   `scripts/ci/check-repo-invariants.py` 强制：凭据文件范围、无 `.env`、无个人家目录路径、链接检查、`MAX_AGENTS_MD_BYTES = 4096`、**桌面/Android 版本号与默认语音模型一致**。

9. **隐私默认值**
   `src-tauri/src/settings_store/preferences.rs:130-131`：`retain_session_history` 与 `record_session_audio` **默认均为 false**；历史写入用户内容文件（`shared/mimi-runtime/src/session_history.rs:1-2`，`MAX_TRANSCRIPT_FILE_BYTES = 16MB`）。
   API Key 存 OS keyring（`KeyringSecretStore`），**不进 preferences**。

10. **按源隔离采集**
    `AudioInput {System, Microphone, Both}`（`shared/mimi-runtime/src/core/audio/audio_input.rs`），**每个源一个 `AudioIngress`**、每个 work item 一个 `PendingPcmGuard`；`connect_source_group()` 在任一源失败时**整体回滚**（`src-tauri/src/session_manager/lanes.rs:35`）。AEC（SpeexDSP）**只作用于麦克风通道**（`src-tauri/src/audio/processing/echo_pipeline.rs`）。

11. **采集 API 选择**
    | 平台 | API | 单应用选择 |
    |---|---|---|
    | macOS | **Core Audio tap**（`AudioHardwareCreateProcessTap`，`src-tauri/src/audio/macos/tap.rs:63`），ScreenCaptureKit 兜底（`tap.rs:421-423`） | tap 指定 PID；SCK `init_with_display_include_applications` |
    | Windows 11 | **WASAPI process loopback**（`src-tauri/src/audio/windows/applications.rs:219`，`PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE`），需 build ≥ 20348（`RtlGetVersion`, :35）；默认走 cpal 全设备 loopback mix | PID 树 |
    | Linux | PulseAudio/PipeWire（`src-tauri/src/audio/linux/mod.rs:1-9`），monitor 默认 sink 并校验；per-app 走 stream token（`linux/streams.rs`） | stream token |

12. **文案单一来源 + 生成校验**
    `shared/provider-copy.json`（schemaVersion、18 locale、entries、compatiblePresets、serviceSetups）→ `src/lib/generated/providerCopy.ts` + Android Kotlin，经 `scripts/providers/sync-provider-copy.py --check` 同步，**drift 直接让 CI 失败**；另有 8 份共享 `*-contracts.json`，让桌面与 Android 执行**同一套断言**。

13. **CI 与测试规模**
    `.github/workflows/ci.yml` 的 `scope` job 先用 Python 架构检查**编排矩阵**，再按 OS 跑 `cargo fmt --check` / `cargo clippy --locked --all-targets -- -D warnings` / `cargo test --locked`，另有 Swift `PCMQueueTests`/`BridgeTests` 与 AppImage/Xvfb 测试。
    `scripts/check.sh` 开四条并行 lane（scripts / shared Rust / desktop Rust / frontend），**隔离 `CARGO_HOME` 与 `npm_config_cache`**，并按 CPU 数限制 cargo 作业与 Vitest worker（「冷 Rust 构建不会让 Vitest worker 超过它 5s 的单测超时」）。
    测试规模：**Rust 1,629 个 `#[test]`** + **163 个前端测试文件** + `shared/mimi-runtime/tests/runtime_invariants.rs` 的 proptest 属性测试 + Swift XCTest。

**它暴露的问题**
- **完全依赖云，没有任何本地 ASR**；也没有 tiny/base 双模型。
- **草稿节奏反而比父项目慢**：最小预览间隔 1.5 s（共享 1.1 s），最快草稿延迟 250 ms，是为供应商配额稳定性做的取舍。
- **`tm_list`（翻译风格示例）在直播路径上被刻意清空**——`clients/pipeline/high_quality_client/request_budget.rs:189-192`：
  > 「`tm_list` 是**一组翻译风格示例**，不是对话历史。把上一份完整文档喂给新的累积前缀，会让模型偏向示例里那份旧的完整输出。」
  （有测试断言 `tm_list` 不存在。）
- **供应商差异被放大**：`docs/releases/*.md` 记录「Alibaba Cloud Audio3 音频迟到导致额外静默」这类问题；且 release note 里写明「**首次字幕延迟未纳入测量**」——连项目自己都没有稳定的首字延迟数据。

**对父项目的启发**
- 父项目是 **Windows-only + Harness 内嵌（Python 引擎 + SSE 网页面板）**，Mimi 的 **Android/iOS 复用 core/runtime 的分层** 值得参考：若父项目将来要出独立壳，把「ASR/翻译/分段/字幕状态」抽到 `shared/` 是正解。
- Mimi 的 `sync-provider-copy.py` 这类**「文案单一来源 + 生成校验」**模式可以直接搬（父项目的 locale 目录目前存在多语言与代码脱节的风险）。
- **`useStableText` 的「非重置最大等待」**是父项目防闪烁规则最该升级成的东西：见 P0-6。

---

### 2.2 AudioScript（niyongsheng/AudioScript）——工程质量最高的全离线方案

**架构**：Tauri v2 + Rust + React/TS，`src-tauri/src/` 下分 `audio/ asr/ translate/ transcript/ overlay/ session.rs(1428 行) commands/ config/ models/`；前端 `src/{main,overlay,shared}`，overlay 是**独立 WebView**（`overlay.html`）。

**它做对的（最值得抄的四点）**

1. **`run_lane` 双通道 + 线程全部预创建**
   `src-tauri/src/commands/mod.rs:97-126` 在 `setup()` 里就建好 `cmd-quick` / `cmd-session` 两个长期线程，各自持一条 `mpsc::Receiver<CmdTask>`；阻塞命令走 `run_lane(lane, task, timeout)`，**禁止 `spawn_blocking`**。
   理由（SPEC §3.3）：CT2/MKL 初始化后再新建线程会卡在 Windows 加载器锁 `LdrInitializeThunk`。
   配套的 **`LocalNmt::init` 预热**（`translate/local_nmt.rs:135-165`）在 init 路径里同步跑一次 "hello"/"你好"，把 CT2/MKL 的懒初始化提前到「还没有别的线程存在」的时刻。上游修复 commit `387198b`「fix: pre-create session workers and warm up CT2」（2026-10-19）。

2. **真·流式识别：sherpa-onnx 在线转写器**
   `asr/streaming.rs:196-228`：`decoding_method = "greedy_search"`、`enable_endpoint = true`，端点规则 `rule1 = 2.4`、`rule2 = trailing_silence_ms/1000`、`rule3 = max_utterance_ms/1000`（`config/mod.rs:96-102`；Interpretation 预设 800/8000 ms，Dictation 1200/20000 ms）。
   `asr/streaming.rs:144-185`：解码器里的 pending 文本即 **partial**，`rec.is_endpoint(stream)` 触发时**同一个 utterance id 升级为 final** 并重置流。
   **关键认知**：这条路径**根本不用 VAD**，所以延迟由 chunk（100 ms）决定而非静音门决定；Silero VAD 只服务于离线 Qwen3-ASR 引擎（`asr/offline.rs:338-351`，threshold 0.5、window 512、min_speech 0.25、16 kHz、单线程），且该引擎**只出 final**（SPEC §5.2 明确「MUST NOT 声称提供逐字 partial」）。

3. **翻译队列 + RAII 关闭守卫**
   `translate/queue.rs`：`JobQueue` = 有界 `VecDeque` + `Condvar`，`push` 满了**丢最旧**并把被丢的 job 返回；`Drop` 关闭队列。
   `session.rs:317-337` 的 `QueueGuard`：会话启动失败后若不关闭队列，单例翻译线程会被永久卡死，之后所有会话**只出原文**——这正是上游 issue #7 / #2。翻译失败置 `translationState = failed`，**不阻塞后续 segment**。

4. **SPEC.md 是唯一真相源，章节号被代码与测试引用**
   §3.3 通道、§4.5 overlay 配置、§5.1/5.2/5.3 引擎、§6 音频、§8 overlay、§11 风险表；`docs/llms.txt` 是给 LLM 读的摘要。

**它做得比父项目差**
- **冷启动 1.25–2.2 s，200 ms 首字预算未达标**：模型在用户点「开始」时才加载；SPEC §11.2 承认修法（`setup()` 里预建引擎）是「**尚未实施**」。父项目在插件加载时就把 faster-whisper 起好。
- **ASR 推理跑在轮询采集的同一线程上**（`session.rs:898` 位于 `audio/mod.rs:903` 的 sink 内），慢解码会拖住 chunk 消费；只有 OS 回调那一层是解耦的。父项目有独立 ASR 线程。
- **CI 从不跑 `cargo test`**：仓库里有 36 个 `#[cfg(test)]` 模块，但 `.github/workflows/build.yml` 只构建不测试；且 pin 的 `flexaudio 0.5.4` **已从 crates.io yank**（2026-10-16，最新 0.8.2）。

**直接可抄进父项目的结论**
> 「本地 NMT 基本不支持增量翻译，边翻边吐只会得到一份不断被推翻的译文」——**只翻译 final segment**，再以同一 segment id + `revision+1` 回填译文。
> 注意这与父项目**当前的做法冲突**：父项目在 `index.js:674-739` 对 partial 文本也发起翻译（靠 `partialTranslationSlots >= 1` + 「译文只能变长」的防闪烁规则兜底）。这不是错，但要知道它的代价：一次 partial 翻译的 HTTP 开销被每个 360 ms 周期放大。

---

### 2.3 Transly（BanTanger/Transly）——把工业化门禁做到极致，也把范围做爆了

**架构**：Cargo workspace 6 crate：`transly-core`（纯领域：只有 serde/schemars/sha2/uuid/chrono/thiserror，**无 Tauri/SQLite/HTTP/FFI**）、`transly-store`（rusqlite 0.32 bundled）、`transly-capture`（OS FFI，`#![deny(unsafe_code)]`）、`transly-runtime`（llama 监管 + reqwest）、`transly-app`（Tauri 壳）、`transly-driver`（无头 CLI）；外加 `engine/` Python sidecar。56,835 行 Rust。

**它做对的（思想层面几乎全部值得抄）**

1. **「规则必须配执行者」**——`AGENTS.md` 的规则表 13 行，最后一行是精髓：
   > 「新增规则时，先找『让错误写法编译不过』或『让 CI 失败』的执行者；找不到才写成上表之外的文档说明。」
   这是本次研究里**性价比最高的一条元规则**。

2. **一个门禁入口**
   `scripts/gate.py`（244 行）维护一张 `GATES` 表（name | proves | argv | needs | host），17 道门：`deps / version / msrv / deps-self-test / contracts / ui-registry / messages / pipeline-registry / catalog / catalog-negative / engine / llama-staging / packaging / frontend-test / frontend-build / rust / windows-target`。
   缺工具 → **exit 127，绝不静默通过**；`--list/--only/--skip`；未知门名直接拒绝；汇总打印 `N/M gates passed`。
   `.github/workflows/verify.yml` 里有且**只有一个 step**：`python3 scripts/gate.py --all`。

3. **封闭错误词表 + `ALL` 常量 + 穷尽匹配 + 覆盖性测试**
   `crates/core/src/enums.rs:11-39` 的 `macro_rules! string_enum` 生成 `pub const ALL`：
   > 「一个映射的完整性很重要时，遍历它而不是点名一个代表性子集：新增成员会在**同一次提交**里让覆盖测试失败，而不是悄悄走进兜底分支。」
   家族规模：`VideoLinkError` 24 个 `VL_*`（:131-156）、`WebLinkError` 5 个 `WEB_*`（:158-164）、`ImageError` 5 个 `IMG_*`（:166-172）、`RuntimeError` 18 个 `RT_*`（:174-191）、`TransportCode`（:193-212）。
   `src-tauri/src/pipeline_dispatch.rs`（969 行）穷尽匹配，测试（:796-845、:847-899）断言：**每个变体映射到自己的 key**、**没有变体塌缩到通用的 `stage.engine_transport`**、**两个变体不共享 key**、缺依赖时 `retryable == false`（「UI 不得提供『从失败阶段重试』」）。

4. **消息 key 扫描器**
   `scripts/check-message-keys.py` 扫描 `crates/` 与 `src-tauri/src` 下所有 `.rs`，正则 `^(stage|pipeline|error|errors|command|update|speech_bar|input_ref)\.[a-z0-9_.]+$` 的字面量，要求每个 key 都在文案目录里；`ALLOWED` 例外必须写原因 + 过期日 + 审批人。
   它说出的失败模式一句话就能说服人：**「用户读到的是 `speech_bar.no_session` 而不是一句人话」**。
   👉 父项目 `index.js` / `client.js` 目前把中文文案直接硬编码在代码里，这正是该脚本要消灭的状态。

5. **契约 + 代码生成 + 有效/无效双向 fixture**
   `contracts/schema.json` 是权威；`generate-contracts/check.py` 比对字节 + 把每个 fixture 喂给**生成的 Python 校验器**；`Job/JobError/Settings` 必须同时有 valid 和 invalid fixture；`StagePath/StateTransition` 要有不变式覆盖。

6. **门禁自检（self-test）**
   `check-dependencies.py --self-test`、`stage-llama-runtime.py --self-test`、`catalog-negative-cases.py`——每个守卫都会**故意植入违规**并要求自己失败。没有这一步，检查会静默腐烂。

7. **显式 skip，绝不假装通过**
   `pytest.skip("no supported system browser on this machine")`（engine/tests/web/test_cdp.py:186）、`pytest.skip("ffmpeg/ffprobe not installed")`（engine/tests/asr/test_asr_units.py:118）；环境变量门 `TRANSLY_TEST_NETWORK` / `TRANSLY_TEST_PYTHON` / `TRANSLY_SMOKE_*`；全仓只有两个 `#[ignore]`，且都注明 "hits the live public endpoint"。

8. **体积红线写清「删什么」而不只是「上限多少」**
   `audit-package.py`（2037 行）：`RESOURCE_BUDGET_BYTES = 200 MiB`、`DUPLICATE_LIBRARY_MIN_BYTES = 1 MiB`、`BROWSER_AUTOMATION_DIRS = {"playwright"}`；`--expect-commit` + `source_dirty` 保证「审计的产物 == 该 commit 上的干净工作树」。

9. **确定性替身只在测试编译**
   `crates/capture/src/fixture.rs` 用 `cfg(any(test, feature="fixture"))`；`check-dependencies.py:199-213` 的 `fixture_feature_violations` 用 `cargo tree -p transly-app -e features` 断言发布构建里**看不到** `feature "fixture"`。注释里写着它防的历史事故：
   > 「那正是这个 App 曾经注入 `FakePlatform`、报告成功，而实际上**一帧都没采到**。」

10. **本地失败绝不降级成云请求**
    `crates/runtime/src/llm/mod.rs`：「本地失败永远不会变成云请求，即使云已启用」——两条独立调用 + 穷尽 match。凭据 `ProviderCredential` 只在内存、`Debug` 打码、无 `Serialize`/`Display`（`llm/provider.rs:18-55`）。

11. **音频格式在库边界就冻结**
    `crates/capture/src/audio/mod.rs`：16 kHz / mono / s16le / 20 ms = 640 B（`PCM_FRAME_BYTES = 640`）；「被拒绝的系统音频源**绝不回退到麦克风**」；采集循环用 100 帧（2 s）有界通道，**写盘落后 2 s 就停止录制**（`OverrunReason::WriteBufferFull`）而不是丢帧。

12. **模型目录的三层证据链**
    `catalog/sources/entries.json`（只 pin，不存 digest）→ `catalog/evidence/<id>.json`（`hf_lfs_oid` / `pinned_download` / `controlled_build`）→ 生成的 `models.json` + `blocked.json`；运行时还要复检 license 文本 digest 与模板 digest（`crates/runtime/src/catalog/admission.rs`）。

**它做得比父项目差**
- **它主动放弃了实时**：`research/19-realtime-viability.md` §0.6「产品取舍：实时字幕移出 v1（已定）」；`src-tauri/src/pipeline_handlers/speech.rs:1-10`「**不存在 partial 事件**：适配器只提交按绝对毫秒与稳定 locator 键控的完整 cue」；`jobs/worker.rs:1049`「一个 cue 就是一整块，**永远不会写入 partial 事件**」。
- **规模爆炸**：6 条 pipeline、20 条 VideoLink stage path、56.8k 行 Rust、17 道门、4 套代码生成器、6 个 workspace crate + Tauri 壳——父项目 ~2.2k 行 Python/JS 能干完的事，它用了两个数量级。
- **保证很薄**：**根目录没有 LICENSE**（`frontend/package.json` 连 `license` 字段都没有）；单次 squash commit；200 MiB 上限下安装包仍 ~162 MB；ASR 实测仅 **2.6–2.9× realtime**（CPU，`research/19` §0.5）。

---

### 2.4 LiveSubtitleTranslator（Jane479/LiveSubtitleTranslator）——Python 侧功能最全

**架构**：PySide6 桌面，3 线程流水线 `core/pipeline.py`（采集→VAD→识别→翻译），Qt 信号总线。2,696 行 Python / 41 文件。UI 占 49%。

**它做对的**

1. **术语表（Glossary）——父项目最大的产品缺口**
   `utils/glossary.py:6-15`：每行一个 `原词=译名`，`#` 注释，**报错带行号**。
   `utils/glossary.py:18-26`：**按词长倒序**替换，ASCII 词边界用 `(?<![a-zA-Z0-9_])` / `(?![a-zA-Z0-9_])` 包裹，避免 `AI` 命中 `PAID`。
   作用点有两处（**双保险**）：
   - **输出侧强制替换**：`engines/cloud.py:147`、`engines/offline.py:37,48`；
   - **提示词注入**：`engines/cloud.py:133-134` 把术语表以 JSON 拼进 system prompt：
     `system += "\n术语对照表：" + json.dumps(terms, ensure_ascii=False)`
   👉 这是**唯一一个能显著降低 ASR 专有名词错字率**的机制，而父项目完全没有。

2. **场景提示词**
   `engines/cloud.py:17-21` 三套预设：`日常对话` / `二次元-VTuber` / `游戏术语`；供应商微调 `engines/providers.py:40-47`：DeepSeek/Ark 用 `thinking:{type:"disabled"}`、DashScope 用 `enable_thinking:false`、Gemini 用 `reasoning_effort:"low"`。

3. **全局热键（真 Win32）**
   `ui/hotkeys.py:7-42`：`RegisterHotKey(NULL, id, MOD_CONTROL|MOD_ALT|MOD_NOREPEAT, ord(letter))`，通过 `QAbstractNativeEventFilter` 拦 `WM_HOTKEY`（0x0312），注册失败优雅降级。
   `Ctrl+Alt+S` 显示/隐藏、`Ctrl+Alt+P` 暂停/恢复、`Ctrl+Alt+L` 锁定点击穿透。
   👉 父项目 overlay **永久点击穿透**（`engine/engine.py:515-517` 写死 `WS_EX_TRANSPARENT`），用户**永远无法拖动或调整它**——这是实打实的产品缺陷。

4. **历史与导出**
   `ui/history.py:56-63`：QTreeWidget 三列（时间/原文/译文），**每次按键实时过滤**；`ui/history.py:65-81` 导出 TXT/SRT（UTF-8 + CRLF）。
   `utils/subtitles.py:28-42`：生成 `HH:MM:SS,mmm` 的 SRT 块，原文 + 译文各一行。

5. **模型下载：钉死 commit + 逐文件 checksum + 断点续传 + 跨进程锁**
   `engines/model_store.py`：
   - 根目录 `%LOCALAPPDATA%\LiveSubtitleTranslator\models-v1`，9 个文件，**643,900,027 B ≈ 643 MB**；
   - **钉住 HF commit**：`Systran/faster-whisper-base @ ebe41f70d5b6dfa9166e2c581c45c9c0cfc57b66`、`mydubber-org/m2m100-418M-ct2-int8 @ 71ff251591f41fa743595db5577a144460d77296`；
   - **逐文件 size + checksum**（`:34-47`）；whisper 系用 git blob sha1（`hashlib.sha1(b"blob {size}\0")`，`:66-76`），翻译系用 sha256；
   - 断点续传：Range header + `.part` 文件，校验 `Content-Range`，原子 `partial.replace(path)`（`:116-149`）；
   - **跨进程锁**：`msvcrt.locking` on `.download.lock`（`:98-113`）。
   👉 父项目 `engine/engine.py:129-180` 的 `ensure_whisper_model()` **只校验最小体积**（model.bin > 1,000,000 B，其余 > 32 B），**没有 checksum、没有 commit pin、没有续传、没有锁**。这是父项目最硬的一个技术债。

6. **配置：原子写 + 类型校验合并**
   `utils/config.py:39-52`：`NamedTemporaryFile` + `replace`；`utils/config.py:33-35` 在 DEFAULTS 之上做**带类型检查**的合并。
   API key 用 `field(repr=False)` 保证**不会泄进日志**（`engines/cloud.py:32`），并且 `tests/test_cloud.py:42-52` **断言 API key 不出现在任何错误信息或 repr 里**。

7. **延迟补偿与溢出显式报错**
   `core/audio.py:58-62`：用 WASAPI 的 `timing["current_time"] - timing["input_buffer_adc_time"]` **减去输入缓冲延迟**。
   `core/audio.py:54-56,82-86`：`paInputOverflow` → **中止 + 用户可见错误**，不静默。

8. **Overlay 的锁定/解锁**
   `ui/overlay.py:98-106`：`setWindowFlag(Qt.WindowType.WindowTransparentForInput, locked)` 后 `re-show` 实现**可切换的点击穿透**；文字标签用 `WA_TransparentForMouseEvents` 让点击穿透到背景；`QSizeGrip` 右下角缩放（`:130-133`）；拖动靠 `mousePress/MouseMove`（`:135-147`）。

9. **测试是真测试**
   9 个 pytest：真 Silero ONNX session（`tests/test_vad.py:37-41`）、`httpx.MockTransport` 打云端并断言 multipart WAV（`tests/test_cloud.py:12-39`）、**下载续传 + 坏 checksum 绝不发布**（`tests/test_model_store.py:10-41`）、SRT/TXT golden string、glossary 最长匹配与词边界。

**它做得比父项目差**
- **完全没有 partial**：必须等 384 ms 静音才出句（`core/vad.py:46-49`：`silence_frames 12 = 384 ms`、`pre_roll_frames 4 = 128 ms`、`min_speech_frames 5 = 160 ms`、`max_frames 187 = 5.98 s`），而父项目 360 ms 出草稿、270 ms 定稿。
- **只有一个 ASR 模型**（base），草稿模型（tiny）没有。
- **翻译是 ASR 之后的额外一次 HTTP 往返**，不能与 ASR 重叠。
- **「翻译中…」占位会反复跳动**，没有父项目那种「译文只能变长」的防闪烁规则。
- Silero ONNX 每 32 ms 跑一次、单线程，比父项目的能量/WebRTC VAD 重。

---

### 2.5 live-bilingual-translator（yal7chen/live-bilingual-translator）——进程级自排除与硬件自检

**架构**：Python + Tk，13 个 .py。`app.py` 777 行（Tk GUI，65 ms 事件泵）、`inference.py` 156、`sessions.py` 221、`windows_audio.py` 233、`window_frame.py` 236、`meeting_notes.py` 75。

**它做对的**

1. **进程级自排除（Process Loopback）——父项目直接可用**
   `native/process_loopback.cpp:77-86`：
   ```cpp
   complete->parameters[0] = 1;  // AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK
   complete->parameters[1] = excluded;  // TargetProcessId
   complete->parameters[2] = 1;  // PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE
   hr = activate(L"VAD\\Process_Loopback", __uuidof(IAudioClient), &complete->activation, complete, &operation);
   ```
   格式 PCM 2ch 44100 Hz 16-bit（cpp:122-128），flags `LOOPBACK | EVENTCALLBACK | AUTOCONVERTPCM(0x80000000)`（cpp:129-130）。
   Python 侧 `windows_audio.py:114-152`：`ProcessCapture.RATE=44100`、`CAPACITY=16384`、soxr 44100→16 kHz。
   **意义**：TTS 播报的声音不会进自己的识别器，而**设备级 loopback 做不到这一点**（wechat-translate 的项目级 loopback 正是为了解决这个）。
   ⚠️ **代价**：进程级 loopback **不是按输出设备隔离**——机器上所有其他应用的声音都会进来。

2. **「自己正在播 → 丢弃音频」的廉价兜底**
   `sessions.py:76-91`：`audio.is_playing(output_index)` 为真时重置识别器并丢弃音频。设备级方案也有这一手。

3. **硬件自检脚本（父项目可以直接抄思路）**
   `verify_hardware.py`：播放 `english.wav` 到耳机 → 检查 0.8 s 内麦克风采样数 > 8000 → CABLE Input → CABLE Output 往返。
   `verify_bilingual.py`：真的打开原生进程 loopback，校验 VB-CABLE zip 的 SHA-256 + Authenticode 签名者必须是 "BUREL VINCENT"，并用 **FFT 证明**被排除进程的 523 Hz 音被衰减 >10 倍、而另一个进程的 997 Hz 存活（`:139-170`）。
   `verify.py` / `verify_meeting.py` 用 `.test/` 里的 fixture 做端到端断言。

4. **会议记录**
   `meeting_notes.py`：目录 `~/Documents/会议记录`，可在 `%LOCALAPPDATA%\LiveTranslator\settings.json` 覆盖；文件名 `会议记录_%Y-%m-%d_%H-%M-%S_%f.txt`，`encoding="utf-8-sig"`, `buffering=1`；格式 `[{HH:MM:SS}] {stream}\n原文  {original}\n译文  {translated}\n\n`（`:60-66`）；双通道「会议音频（英文）/ 本人麦克风（中文）」。

5. **双向引擎 + TTS 播报**
   en→zh = `models/opus`（Zoowr opus-mt-en-zh-ct2-int8，目标 token `>>cmn_Hans<<`，separator `""`）；zh→en = `models/opus-zh-en`（Sams200 opus-mt-zh-en，separator `" "`）。
   TTS = Kokoro（`OfflineTtsKokoroModelConfig(model.onnx, voices.bin, tokens.txt, espeak-ng-data, lexicon-us-en.txt, lexicon-zh.txt)`，`num_threads=4`、`provider=cpu`、`max_num_sentences=1`）；voices Heart 3 / Michael 16 / Emma 21 / Daniel 24；中文播报走 `cn2an.transform(text,"an2cn")` + sid 47。
   「朗读」开关：勾选后 TTS 声音走耳机（`headphone`）而非扬声器（`app.py:478-483`），避免自听回授。
   播放队列 `Queue(maxsize=2)` 丢最旧，溢出提示「中文播报积压，已略过较早的待播译文」。

6. **显式丢最旧的背压**
   `sessions.py:113-120` 的 `enqueue_recent`；`inference.py` 会议链路 collect→render→main 三段，语音段上限 4.8 s。

**它做得比父项目差**
- **没有 partial**：`Zipformer` 在线转写器有 endpoint 规则，但只在句子结束时整句翻译。
- **无防闪烁**：partial 标签是整块替换，结束瞬间清空（`app.py:682-685`）。
- **架构债**：`app.py` 单文件 777 行、线程间用字符串化 `Queue` IPC。
- **进程级 loopback 的捕获范围反而更宽**（见上）。

---

### 2.6 wechat-translate（oldxukaiming/wechat-translate）——手写 COM 的狠活（但整体最脏）

**架构**：Python + Tk，28 文件 / 6,113 行。`app.py` 2018、`audio_subtitle.py` 1483、`window_capture.py` 660、`wechat_ocr_engine.py` 686、`translator.py` 725。

**它做对的**

1. **纯 ctypes 手写 WASAPI，无 soundcard / pywin32 / comtypes / C 扩展**
   `audio_subtitle.py:189`：
   ```python
   def _com_call(ptr, idx, restype, argtypes, *args):
       vtable = ctypes.cast(ptr, ctypes.POINTER(ctypes.POINTER(ctypes.c_void_p)))[0]
       ...
   ```
   Vtable 索引全部写死：IAudioClient `Initialize=3 / GetMixFormat=8 / Start=10 / Stop=11`；IAudioCaptureClient `GetBuffer=3 / ReleaseBuffer=4 / GetNextPacketSize=5`；IMMDeviceEnumerator `EnumAudioEndpoints=3 / GetDefaultAudioEndpoint=4 / GetDevice=5`。
   loopback flag `AUDCLNT_STREAMFLAGS_LOOPBACK = 0x00020000`（`:123`，在 `:525` 应用）。

2. **直接向系统索要 16 kHz mono int16**
   `audio_subtitle.py:772-777`：`AUDIOCLIENT_ACTIVATION_PARAMS` 走进程 loopback 时请求 `_WAVEFORMATEX(1, 1, 16000, 32000, 2, 16, 0)` + `LOOPBACK | AUTOCONVERTPCM | SRC_DEFAULT_QUALITY`。
   👉 **这条证明父项目的 `soundcard` 路径同样可以拿到目标格式**，省掉一层自己做的重采样（父项目现在是 `soundcard` 拿 48k float 再自己转）。

3. **进程 loopback 的 COM 完成回调是手搓的**
   `audio_subtitle.py:712-744`：自己拼 `_QI_FN / _AR_FN / _AC_FN` vtable；`QueryInterface` 只接受 `IUnknown / IAgileObject / IActivateAudioInterfaceCompletionHandler`，否则返回 `E_NOINTERFACE (-2147467262)`；激活超时 4.0 s（`:763`）；ctypes 对象用 `self._refs` 保活。**不需要管理员权限。**

4. **自己排除自己的进程树**
   `audio_subtitle.py:1318-1320`：激活参数 `mode = 1`（`PROCESS_LOOPBACK_MODE_EXCLUDE_TREE`）+ `target_pid = os.getpid()` ⇒ 捕获「除自己外所有进程」。
   Teams 模式通过窗口枚举 + `QueryFullProcessImageNameW` 找 `ms-teams.exe / teams.exe / msteams.exe` 的 PID（`:649-682`）。

5. **「自动选设备」：所有渲染端点 loopback + 一个进程 loopback，每 tick 取 RMS 最大的那路**
   `audio_subtitle.py:1377-1387`；死流会被回收。

6. **免费翻译的后备链 + LRU 缓存 + 哨兵批处理**
   `translator.py`：Bing（抓 `cn.bing.com/translator` 的 `IG:"([0-9A-Fa-f]+)"` 与 `params_AbusePreventionHelper = [(\d+), "([^"]+)", (\d+)]`，过期 `max(120, ttl_s-60)` 且上限 1800 s，`statusCode` 205 触发一次强制刷新+重试，`:352-357`；批处理哨兵 `SEP = "\n<<<SEP_9182>>>\n"`、`MAX_CHUNK_CHARS = 900`；混合语言时用 `fromLang="en"` 重试，`:365-373`）→ Google（`translate_a/single?client=gtx`，批 ≤3500 字符）→ MyMemory（480 字符上限 + 脚本检测 kana→ja / hangul→ko / CJK→zh-CN）。三者都失败才聚合错误（`:661-697`）。
   LRU：`OrderedDict` key `(engine_id, target_lang, text)`、`max_cache=5000`、`move_to_end`、`popitem(last=False)`、`Lock`（`:601-632`）。

7. **音频诊断：把最常见的失败变成自助排查**
   `audio_subtitle.py:875-973`：Citrix 判定（`SESSIONNAME` 含 "ICA" 或 `GetSystemMetrics(0x1000)` 非零，`:881-886`）→ **真的去打开进程 loopback 探针** → 1.0 s 内每 50 ms 采样逐声道 peak RMS 与包数，信号阈值 `peak >= 0.002`（`:942`）→ 若 HDX Teams 媒体卸载导致语音在 VDA 本地解码，则 VDA 里根本没有音频（`:951-960`）。
   实时循环里连续 8 s 零 RMS 会提示「运行音频诊断」（`:1415-1421`）。
   👉 父项目一旦用户报「没字幕」，目前没有任何诊断路径。

8. **多显示器截图与自绘 overlay**
   `window_capture.py:153-169` 用 `SetThreadDpiAwarenessContext` 声明 Per-Monitor-V2；跳过 cloaked 窗口；解析 `DWMWA_EXTENDED_FRAME_BOUNDS`；给窗口打 `[屏N]/[跨屏]` 标签（`:200-223`）。`PrintWindow(PW_RENDERFULLCONTENT=2)` 抓后台窗口（`:384-410`），黑屏/截断时回退到虚拟桌面 BitBlt（`:413-431,491-552`）。`FrameChangeDetector` 降到 200x120 灰度，`mad >= 1.4` 或 `changed_ratio(diff>12) >= 0.004` 才算变了（`:631-660`）。

**它做得比父项目差（且差很多）**
- **没有 partial**，而且静音门 **0.70 s**（`audio_subtitle.py:1297-1302`：`rms_threshold = max(0.002, config.asr_vad_threshold)`、config 默认 0.008；silence 0.70 s；min 0.45 s；max 6.8 s；5.3 s 且静音 ≥0.25 s 强制切）——比父项目的 270 ms 差得多。
- **`np.interp` 线性重采样**（`:395-434`）有混叠问题。
- **0.2 s 轮询 + 屏幕 diff** 的架构与父项目的「语音优先」定位无关，约 1,900 行屏幕子系统对父项目没有价值。
- **手写 vtable 索引没有编译期链接**，索引错了就是**静默内存损坏**。
- **零日志**：7 个文件里 `import logging` 命中数为 0，没有文件日志。
- **合规红线**：`ocr_runtime/` 里**重新分发腾讯微信 4.x 的专有二进制**（`Weixin.exe` 3 MB、`wxocr.dll` 24.5 MB、`mmmojo_64.dll` 2.5 MB、`.xnet` 模型 ≈ 55 MB），仓库**没有 LICENSE 文件**。这 55 MB 不可合法复用。
- 另外它依赖 `speech_recognition.recognize_google`，**需要 PATH 上有 `flac` 可执行文件**，而这个依赖既不在 `requirements.txt` 也不在 README（`audio_subtitle.py:1110-1131`）。

---

## 3. 给父项目的可执行建议（按性价比排序）

### P0 — 直接补产品缺口（1～2 天）

| # | 建议 | 来源 | 落地位置 |
|---|---|---|---|
| 1 | **术语表（Glossary）**：输出侧强制替换（长词优先 + ASCII 词边界）+ 提示词注入 JSON，两处都做 | LST `utils/glossary.py:6-26`、`engines/cloud.py:133-147` | 新增 `engine/glossary.py`；`index.js` 翻译提示拼接；`client.js` 设置页加编辑框 |
| 2 | **模型下载加 sha256 + 钉住 commit + 原子发布**（父项目现在只查最小体积） | LST `engines/model_store.py:34-149`；AudioScript `model-catalog.json` | `engine/engine.py:129-180` 的 `ensure_whisper_model()` |
| 3 | **overlay 点击穿透做成可切换**（现在永久穿透，用户无法拖动） | LST `ui/overlay.py:98-106`；AudioScript `OverlayMode::Locked/Edit` | `engine/engine.py:515-517` + `client.js` |
| 4 | **历史面板 + SRT/TXT 导出** | LST `ui/history.py:56-81`、`utils/subtitles.py:28-42`；LBT `meeting_notes.py:60-66` | 父项目目前完全没有 |
| 5 | **全局热键**（显示/隐藏、暂停、锁定穿透） | LST `ui/hotkeys.py:7-42` | `engine/engine.py` 加 Win32 `RegisterHotKey` 线程 |
| 6 | **⭐ 把防闪烁从「业务层长度比较」升级为「表现层稳定器」** | Mimi `src/windows/overlay/timeline/animation.ts:61` 的 `useStableText(text, settleMs, maxWaitMs)` | 父项目现在用「译文长度不能变短」代替「延迟显示」→ 译文变短时卡住旧译文。改成：安静 `settleMs` 后显示、且**持续流式下每 `maxWaitMs` 必显示一次**（非重置上限）、final 文本绕过延迟。源文 180/750 ms，译文 400/1500 ms |
| 7 | **⭐ draft/final 改为「事件类型 + segmentId 身份配对」**，禁止按文本匹配 | Mimi `shared/mimi-core/src/models.rs:217`、`subtitle_reducer.rs:489` | 歌词/重复句场景下文本匹配会错配。父项目已有 `segmentId`，成本低 |
| 8 | **⭐ 在途翻译请求「排队」而非「取消」** | Mimi `clients/pipeline/high_quality_client/preview.rs:187-195` | 父项目 360 ms 一版草稿 + `partialTranslationSlots >= 1`，快速语流下容易出现请求饿死。需要显式的「pending revision 替换」语义 + 队列上限 |
| 9 | **翻译重试分类 + 有上限退避 + 限流暂停** | Mimi `shared/mimi-core/src/translation_policy.rs` | `Permanent / Temporary / RateLimited`；429→限流；`min(8000, 600<<n)`；限流时暂停预览 30 s；final 队列 `MAX_FINAL_QUEUE_DEPTH = 3` + `FINAL_DEADLINE_MS = 45_000`，溢出显式报错而非无限排队 |
| 10 | **⭐ 内容零留存诊断** | Mimi `core/diagnostics/support_diagnostics.rs:1-2`、`core/diagnostics/latency.rs:1-24` | 父项目 `index.js` / `engine.py` 的日志要确保**不落识别/翻译文本**，只落长度、数量、语言码、耗时；支持报告上限 16 KiB |

**落地状态**：#1（术语表）已实现——`glossary.js`（面板侧规则）、`engine/glossary.py`（悬浮层侧规则）、`engine/engine.py` 读取 `--glossary` 并在字幕命令上强制替换、`index.js` 把术语表注入翻译提示词并推送给引擎、`client.js` 右侧设置面板加术语表编辑框；两侧规则共用 `test/fixtures/glossary-cases.json`，Python 与 JavaScript 各跑一遍同一份用例，规则跑偏即测试失败。

### P1 — 把「规则必须配执行者」搬过来（1 天，性价比最高）

抄 Transly 的两件套，落到父项目（JS+Python）：

1. **一张 `docs/AGENTS.md` 规则表**（规则 | 执行者），末尾照抄那句：
   > 「新增规则时，先找『让错误写法编译不过』或『让 CI 失败』的执行者；找不到才写成该表之外的文档说明。」
2. **一个门禁入口** `scripts/gate.py`，`GATES` 表（name | proves | argv | needs | host），CI 里**只有一个 step** 跑 `python3 scripts/gate.py --all`。
   父项目可起步的 8～12 道门：`fmt/lint`、`pytest`、`node --test`、`message-key 扫描`、`locale key 完整性`、`版本号一致性`、`打包体积`、`依赖分层/许可扫描`、`模型清单校验`。
   抄 Transly 的三条细节：**缺工具 → exit 127 绝不静默通过**、未知门名直接拒绝、每道门都要有 `--self-test`（故意植入违规并要求自己失败）。

**配套抄「封闭错误词表 + ALL 常量 + 覆盖性测试」**：父项目 `index.js` 现在把中文文案直接硬编码在代码里（`index.js:26-27` 等），应改为 message key + 一张文案表 + 一个扫描脚本 + 一条「每个 key 都必须有文案、不得共用兜底 key」的测试。这是 Transly 说的那句「用户读到的是 `speech_bar.no_session` 而不是一句人话」所指向的同一个问题。

**再配套抄 Mimi 的「文案单一来源 + 生成校验」**：`shared/provider-copy.json` → `scripts/providers/sync-provider-copy.py --check`，**drift 直接让 CI 失败**。父项目的 `locale/*.json` 目前靠人工同步，可照此改成「一份源 + 脚本生成 + CI 校验」。

**再抄 Mimi 的 `scripts/ci/check-repo-invariants.py`**：它把一批「靠人记着别犯」的约束变成了可执行检查（凭据文件范围、无 `.env`、无个人家目录路径、链接检查、`MAX_AGENTS_MD_BYTES = 4096`、**桌面/Android 版本号与默认语音模型一致**）。父项目可对应地检查：locale key 完整性、模型清单 sha256、版本号一致性、插件体积上限。

### P2 — 音频采集升级（中期）

- **直接向 WASAPI 索要 16 kHz mono int16**（wechat `audio_subtitle.py:772-777` 已证明可行），替代父项目现在的「拿设备原生格式 + 自己重采样」。
- **考虑进程级 loopback 自排除**（LBT `native/process_loopback.cpp:77-86`；Mimi 在 Windows 也用 `PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE` 做单应用选择，`src-tauri/src/audio/windows/applications.rs:219`）：如果将来加 TTS 播报或做「边播边听」演示，设备级 loopback 会把自己的声音吃进去。代价是捕获范围变宽。
- **沿用父项目已经做对的两点**：系统音频会话绝不回退麦克风（Transly `crates/capture/src/audio/mod.rs`、Mimi `AGENTS.md` 都把这条写成硬约束；Mimi 还做到**每个源一个独立队列 + 任一源失败整体回滚**，`src-tauri/src/session_manager/lanes.rs:35`）；采集落后就**停止并报错**而不是丢帧（Transly `OverrunReason::WriteBufferFull`）。

### P3 — 可选：换 ASR 引擎（中期，工作量大）

AudioScript 证明了 sherpa-onnx 在线转写器能给出 ~100 ms 粒度的 partial 且**不需要 VAD**，且**只翻译 final 段**（SPEC §5.3：「本地 NMT 基本不支持增量翻译，边翻边吐只会得到一份不断被推翻的译文」）。
父项目现在是「VAD + faster-whisper tiny 草稿 + base 定稿 + 对 partial 也翻译」。如果换引擎，**顺带把翻译策略收敛到「只翻 final」**，翻译 HTTP 开销会显著下降。

⚠️ 但注意 AudioScript 自己的教训：**模型加载要放在插件初始化路径里预热**（CT2/MKL 懒初始化 + Windows 加载器锁），父项目在 Python 侧同样要在启动时就把 ctranslate2 / onnxruntime / faster_whisper import 并跑一次微型推理预热。

### P4 — 可选：上 TTS 播报 / 会议模式

live-bilingual-translator 展示了完整的「会议同传」链路：`麦克风 → VAD → 语块队列(3) → SenseVoice-zh → zh→en CT2 → Kokoro TTS → 播到 CABLE Input`，整体环延迟 ≈ 0.36 s VAD 静音 + SenseVoice + CT2(beam=4) + Kokoro CPU，单段上限 4.8 s。
若父项目要做这个方向，三个要点：① 进程级自排除（否则 TTS 会被自己听回去）；② 播报队列 `maxsize=2` 丢最旧并显式提示；③ 「朗读」开关把声音切到耳机而非扬声器。

### 不建议抄的（明确列出，避免踩坑）

| 别抄 | 原因 | 来源 |
|---|---|---|
| Transly 的 6 pipeline / 20 stage path / 56.8k 行 Rust / 17 道门 | 过度工程；父项目的问题不是规模不够 | Transly 自身 |
| Transly 的「实时移出 v1」 | 父项目的实时能力是**现有优势**，不是要补的短板 | `research/19-realtime-viability.md` §0.6 |
| Mimi 的「最小预览间隔 1.5 s / 共享 1.1 s」 | 那是为云端供应商配额稳定性做的取舍；父项目走本地模型，360 ms 草稿周期更合适 | `core/subtitles/preview_pacing.rs:8-14` |
| Mimi 的 `tm_list`（翻译风格示例）在直播路径上喂历史 | 项目自己已证伪：会把模型偏向示例里那份旧输出 | `request_budget.rs:189-192` |
| wechat 的手写 vtable 索引 | 无编译期检查 ⇒ 静默内存损坏 | `audio_subtitle.py:189` |
| wechat 的 `np.interp` 重采样 | 混叠 | `audio_subtitle.py:395-434` |
| wechat 的 0.2 s 轮询 + 屏幕 diff 子系统 | 与语音优先定位无关 | `window_capture.py` |
| LBT 的「整块替换 partial、无防闪烁」 | 父项目的「译文只能变长」规则更好 | `index.js:711` |
| 任何依赖「云端免费爬虫」的翻译后端 | Bing/Google/MyMemory 抓取随时会挂 | `translator.py:266-415` |
| wechat 的 `ocr_runtime/` 二进制 | 腾讯专有二进制再分发，无授权 | 仓库无 LICENSE |

---

## 4. 许可与合规风险

| 项目 | 声明 | 风险 |
|---|---|---|
| Mimi | MIT | 低 |
| AudioScript | MIT（但内置 OPUS-MT **zh→en 是 CC-BY-4.0，需署名**；NLLB-200-distilled-600M 是 **CC-BY-NC-4.0，仅限非商业**） | 若父项目商用，NLLB 不可用 |
| Transly | **根目录无 LICENSE** | 不可复用代码 |
| LiveSubtitleTranslator | MIT（内置 Silero VAD v6.2.3，MIT，`assets/SILERO-LICENSE.txt`；faster-whisper base + M2M100 的许可另计） | 中 |
| live-bilingual-translator | **无 LICENSE** | 不可复用代码；另内置 VB-CABLE 驱动（第三方驱动，需确认分发许可） |
| wechat-translate | **无 LICENSE** + **再分发腾讯微信专有二进制 ≈55 MB** | **红线，不可复用** |

> 结论：**代码可参考借鉴**（思路、参数、公开 API 事实），**代码本身不可直接复制**（除 MIT 的 Mimi / AudioScript / LST，且仍需逐文件核对上游许可与内置模型许可）。

---

## 5. 研究方法与可复核性

- 六个仓库均 `git clone --depth 1` 到 `research/repos/<name>`，HEAD 记录见附录 A。
- 采用**六个并行子代理**逐仓库深读，每个子代理被要求：所有结论带**文件路径 + 行号**、参数给出**精确数值**、关键逻辑附 **5～15 行原文摘录**，并额外输出「可借鉴 5–8 条 / 比父项目差的 2–3 条」。
- 父项目基线由主代理单独通读（`index.js` 1001 行、`client.js` 35344 B、`engine/engine.py` 843 行、`cordis.patch.yml`、`package.json`），用于判断「谁更好」。
- 未运行任何仓库的构建或测试（本机为 macOS，几个项目是 Windows-only；结论均来自源码与仓库内文档）。
- 每条「实测」类数字都来自仓库自带的文档（如 AudioScript `docs/llms.txt:66-67`、Transly `research/19-realtime-viability.md`），已在正文标明出处。

### 附录 A — 克隆清单

| 目录 | HEAD | 时间 | 提交数 |
|---|---|---|---|
| `research/repos/Mimi` | `5082e9a` | 2026-12-08 | 正常历史 |
| `research/repos/AudioScript` | `652e3f0` | 2026-12-11 | 正常历史 |
| `research/repos/Transly` | `6889973` | 2026-12-10 | **1（squash）** |
| `research/repos/LiveSubtitleTranslator` | `30b7d51` | 2026-12-10 | 1 |
| `research/repos/live-bilingual-translator` | `2de8c7a` | 2026-12-10 | **1（squash）** |
| `research/repos/wechat-translate` | `e11cc16` | 2026-12-09 | 正常历史 |
