# 实时字幕插件模型候选调研（识别 / 翻译 / 实时翻译）

> **目标**：在 Apple M4（10 核 / 24 GB，无 CUDA）上提升 `dsh-realtime-subtitles` 的识别与翻译质量，同时守住延迟预算（草稿 ≈200 ms；最终 <≈700 ms / 3.5 s 片段；翻译 p50 287 ms）。
> **日期**：2026-12-11。**方法**：只采信一手来源（官方文档、模型卡、源码、论文、发布包清单、HF-Mirror API）；二手文章只作线索并回溯到一手页面（例如 Mimi 的 provider 对照表 [68]）。无法在一手来源中找到的数字一律写「未找到一手数据」；推断值写「估计」并给出理由。
> **实测环境**：macOS 26（Swift `#available(macOS 26.0)` 分支可执行）、faster-whisper 1.2.1 + ctranslate2 4.5.0（插件 venv `~/.dsh/realtime-subtitles/venv`）、sherpa-onnx 2.0.4。实测音频是 sherpa-onnx SenseVoice 发布包内的 `test_wavs/ja.wav`、`en.wav` 截取前 1.0 s / 3.5 s —— 短样本，结论只作量级参考，不代表真实会议音频 [71]。
> **路径说明**：用户要求 `research/model-candidates.md`；`research/` 现有笔记用 SCREAMING-KEBAB-CASE（`COMPARATIVE-ANALYSIS.md`），故本文件名为 `MODEL-CANDIDATES.md`（本卷大小写不敏感，`model-candidates.md` 同样可打开）。

## 1. 结论与推荐

1. **草稿层换 SenseVoice-Small int8（sherpa-onnx，163 MB 包）** —— 本机实测 3.5 s 日语片段 p50 44.5 ms，比 tiny 的 222 ms 快约 5 倍，且论文里 CommonVoice ja CER 11.96 明显好于 Whisper-Small 的 19.51 [7][71]；代价是 `engine/engine.py` 要新增一条 sherpa-onnx 路径（不是换 `--asr-repo`），且权重许可为 FunASR Model License（"仅供参考和学习"、适用法律未指定）[8]。
2. **最终层先灰度 `--asr-repo Systran/faster-whisper-small`（model.bin 483.5 MB，零代码改动）** —— 同片段 3.5 s 日语 p50 1.66 s，超出 700 ms 目标，只适合"准确率优先"的长句；建议按片段长度分流而不是全量替换 [2][71]。
3. **翻译 Tier 1 改走 DSH 的 `deepseek-flash` 路由（thinking off，需 sessionId）** —— 官方定价输入 $0.15/M（缓存未命中、低峰）、输出 $0.6/M [38]；术语一致性可继续靠现有 glossary system prompt [69]；延迟未实测，必须先量首字与整段延迟。
4. **先做零风险改动：把 `llmTranslate` 的 `text-delta` 改成边到边回调** —— 当前实现把整段拼完才返回，宿主拿不到增量 [69]；这是把翻译"首字"提前的唯一确定性收益。
5. **云端识别只作为"零维护 + 更高准确率"的备选：Deepgram Nova-3 Multilingual（$0.0058/min ≈ $0.35/h，语种表含日语）** —— 需 API key、官方未公布端到端延迟、国内可达性未验证 [25][26]。

## 2. 识别模型候选

### 2.1 本地候选

| 候选（model id / repo） | 体积 | 运行时 / Apple Silicon CPU | 日语 / 英语准确率证据 | 延迟（本机实测或估计） | 许可 | 集成成本 | HF-Mirror |
|---|---|---|---|---|---|---|---|
| `Systran/faster-whisper-tiny`（现状草稿） | model.bin 72 MB；仓库合计 78 MB [77] | faster-whisper / CT2 int8，CPU 可跑 [1] | 无 per-language WER（模型卡只有 82 语种说明）[4] | 实测 ja3.5 p50 222 / p90 259 ms；en3.5 202 / 373 ms [71] | MIT [77] | 已是现状 | 有 |
| `Systran/faster-whisper-base`（现状最终） | model.bin 138 MB；仓库 148 MB [77] | 同上 | 同上 | 实测 ja3.5 410 / 418 ms；en3.5 417 / 464 ms [71] | MIT [77] | 已是现状 | 有 |
| `Systran/faster-whisper-small` | model.bin 483,546,902 B；仓库 486 MB [2][77] | 同上 | SenseVoice 论文以 Whisper-Small 为基线：CommonVoice ja CER 19.51、en WER 14.85 [7] | 实测 ja3.5 1657 / 1725 ms；en3.5 1155 / 1164 ms（8 线程）[71] | MIT [77] | `--asr-repo` 直接换 | 有 |
| `Systran/faster-whisper-medium` | 仓库 1531 MB（model.bin 1457 MB，用户已核实）[77] | 同上 | 未找到一手数据（本轮未取 per-language WER） | 估计 3–5 s / 3.5 s 片段（small 实测 1.66 s × 参数量比 769M/244M ≈ 3.2）[71] | MIT [77] | `--asr-repo` | 有 |
| `Systran/faster-whisper-large-v3` | 仓库 3091 MB（model.bin 2944 MB，用户已核实）[77] | 同上 | SenseVoice 论文：Whisper-Large-v3 CommonVoice ja CER 10.34、en WER 9.39 [7] | 估计 8–12 s / 3.5 s 片段（turbo 实测 4.6 s，large-v3 decoder 层数与参数量更高）[71] | MIT [77] | `--asr-repo`；文件布局不同（preprocessor_config.json + vocabulary.json） | 有 |
| `deepdml/faster-whisper-large-v3-turbo-ct2` | model.bin 1,617,884,929 B；仓库 1622 MB [3][77] | 同上 | 未找到一手数据（模型卡无 per-language WER 表）[4] | 实测 ja3.5 4625 / 4755 ms；en3.5 4911 / 4968 ms [71] | MIT [77] | `--asr-repo` | 有 |
| `distil-whisper/distil-large-v3` | 仓库 12,529 MB（含多种格式）[77] | 同上 | 仅英语（English-only）[5] | 未实测 | MIT [5][77] | 不可用于日语 | — |
| **SenseVoice-Small int8**（`sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17`） | 包 163,002,883 B；`model.int8.onnx` 239 MB [9] | sherpa-onnx（ONNX Runtime，CPU）；另有 llama.cpp GGUF 运行时 [75][76] | 论文 Table 6：CommonVoice ja CER **11.96**、en WER 14.71、5 语种平均 10.56（Whisper-Small 20.68 / Whisper-Large-v3 9.66）[7]；模型卡称 40 万小时训练、50+ 语种、"优于 Whisper"[6] | 实测（4 线程）ja3.5 **44.5 / 50.7 ms**；en3.5 52.9 / 71.5 ms；1.0 s 片段 21–27 ms [71] | FunASR Model License v1.1（`other` / model-license）[6][8] | 需在 `engine/engine.py` 新增 sherpa-onnx 分支（`pip install sherpa-onnx`） | 有（发布包 + HF 镜像） |
| **Qwen3-ASR-0.6B int8**（`sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25`） | 包 878,702,423 B [9]；GGUF Q8_0 805 MB + mmproj 214 MB [72]；MLX 8bit 1011 MB [73] | sherpa-onnx / llama.cpp / MLX，CPU 可跑 [10] | 模型卡：30 语言 + 22 中文方言，含 ja/en；Offline 与 Streaming 两种模式；多语种聚合 WER CommonVoice 12.75（0.6B）/ 9.18（1.7B）vs Whisper-large-v3 10.77；英语 Fleurs-en 4.39（0.6B）/ 3.35（1.7B）vs 4.08；**无 per-language 日语 WER**[11] | 未实测；Streaming 相对 Offline 的代价（Avg WER）：0.6B 3.48→4.40、1.7B 2.69→3.33 [11] | Apache-2.0 [11] | 需新引擎；自带语种识别（可恢复 `--lang auto`）[11] | 有 |
| Moonshine Streaming Small / Tiny ja | 452 MB / 109 MB [12][13] | 官方 transformers/PyTorch；**sherpa-onnx 发布包里没有 streaming ja**（只有 base/tiny ja 量化包）[9]；英语流式版仅英语 [15] | 卡片自报：`fleurs_ja` CER 7.99、`reazonspeech_ja` CER 26.31（small）；tiny "CER 差约 2.5"；~80 ms lookahead [12][13] | 未实测；估计 50–150 ms / 短片段（理由：27M–113M 参数、50 Hz 前端、流式滑窗；无一手数字） | MIT [12][13][77] | 需 PyTorch 运行时或自行转 ONNX，与 CT2 路径不兼容 | 有 |
| Moonshine base / tiny ja 量化（`sherpa-onnx-moonshine-base-ja-quantized-2026-02-27` 等） | 104 MB / 48 MB [9] | sherpa-onnx CPU | 卡片表：moonshine tiny 27M FLEURS CER 17.87 / CV17 18.3；whisper tiny 47.2 / 96.11；whisper medium 11.5 / 29.09 [14] | 未实测 | `other`（非商用 Moonshine Community License）[14][16][77] | 需新引擎 | 有（发布包） |
| Parakeet TDT-CTC 0.6B ja int8（`sherpa-onnx-nemo-parakeet-tdt_ctc-0.6b-ja-35000-int8`） | 489 MB [9]；HF 仓库 2491 MB [77] | sherpa-onnx CPU | 未找到一手数据（本轮未取卡片 WER）；日语专用（repo / 包名标 ja，英语支持未核实）[17] | 未实测 | CC-BY-4.0 [17][77] | 需新引擎 | 有 |
| 流式 Zipformer 多语种（`csukuangfj/sherpa-onnx-streaming-zipformer-ar_en_id_ja_ru_th_vi_zh-2025-02-10`） | 340 MB（10 文件）[74] | sherpa-onnx 在线 transducer（真流式） | 未找到一手数据（sherpa 文档页未发布该模型 CER/RTF） | 未实测；估计 chunk 级 100–300 ms（理由：存在 320 ms chunk 变体、transducer 逐块解码；无一手数字）[74] | 未找到一手数据（API 无 license 字段）[77] | 需新引擎；asr-models 发布包里没有这个多语言流式包，需从 HF 拉 [9][74] | 有 |
| 日语微调 CT2：`TransWithAI/whisper-ja-1.5B-ct2` | model.bin 3087 MB；仓库 3091 MB [18][77] | faster-whisper / CT2 | 未找到一手数据（卡片无 WER） | 估计 >4 s / 3.5 s 片段（按 1.5B 参数与 turbo 实测 4.6 s）[71] | 未找到一手数据（API 无 license 字段）[77] | `--asr-repo` 可换，但不建议 | 有 |
| 日语微调 CT2：`zh-plus/faster-whisper-large-v2-japanese-5k-steps` | 仓库 3088 MB [77] | faster-whisper / CT2 | 未找到一手数据 | 估计 >4 s | MIT [19][77] | `--asr-repo` | 有 |
| WhisperKit CoreML（`argmaxinc/whisperkit-coreml`） | 仓库合计 30,792 MB；large-v3-turbo TextDecoder 1813 MB [20] | Swift + CoreML（Apple Neural Engine） | 未找到一手数据（本轮未取 WER 表） | 未实测；估计 300–800 ms / 3.5 s 片段（理由：ANE 加速 + turbo 4 层 decoder；无一手数字） | MIT（此前归档记录，本次 API 返回空）[20] | 需写 Swift 组件并与 Python 引擎通信 | 有 |
| MLX `mlx-community/whisper-large-v3-turbo` | 1614 MB（fp16）[21] | mlx-whisper（Apple GPU） | 未找到一手数据 | 未实测 | 未找到一手数据 | 需新依赖（mlx-whisper） | 有 |
| Apple `SpeechTranscriber`（系统框架，macOS 26） | 系统内置；本机已装 9 个英语 locale，日语需下载 [22] | Swift / Speech 框架，本机执行 | 未找到一手数据（Apple 未公布 WER） | 未实测 | 系统框架 | 需 Swift 组件；本机 `isAvailable=true`、`supportedLocales` 含 ja_JP [22][71] | — |

### 2.2 云端 / 流式识别候选

| 候选 | 协议 / 流式 | 日语 + 英语 | 价格（一手） | 延迟 | Key / 账号 | 集成成本 |
|---|---|---|---|---|---|---|
| Deepgram Nova-3 Multilingual | WebSocket 流式 | 语种表含 Japanese [26] | Streaming $0.0058/min（≈$0.35/h，原价 $0.0092）；注册送 $200、无需信用卡 [25] | 未找到一手数据 | 需 API key | 替换本地 ASR，需新增 provider |
| Deepgram Flux STT Multilingual | WebSocket 流式 | `flux-general-multi` 含 ja [26] | $0.0078/min（≈$0.47/h）[25] | 未找到一手数据 | 需 API key | 同上 |
| AssemblyAI Universal-2 / STT-3.7 | Universal-2 流式；STT-3.7 定价页写 "for recorded audio"[27] | Universal-2 标 99 语种；STT-3.7 标 32 语种 + 自动语种检测；日语是否在流式语种表未核实 [27] | Universal-2 $0.15/h；STT-3.7 $0.21/h；Keyterms $0.05/h [27] | 未找到一手数据 | 需 API key | 同上 |
| Azure AI Speech（实时转写 / 语音翻译） | WebSocket 流式 | 支持日语（未逐条核实语种表） | F0：实时转写 5 小时/月、语音翻译 5 小时/月免费；付费单价未找到一手数据 [28] | 未找到一手数据 | 需 Azure 账号 + key | 同上 |
| 阿里云 `paraformer-realtime-v2` | WebSocket 流式 | 官方页：中（含方言）、英、日、韩；`language_hints`；支持热词 [30] | 0.00024 元/秒（华北2，≈0.864 元/小时）；RPM 1200 [30][31] | 未找到一手数据 | 需 DashScope key | 同上 |
| 百度实时语音翻译（识别 + 翻译合一） | WebSocket `wss://aip.baidubce.com/ws/realtime_speech_trans` | 45 语种含日语；pcm 8k/16k/44.1k、16 bit 单声道 [34] | 10 元/小时（按量）；100 小时 950 元；免费测试额度 [34] | 未找到一手数据 | 需 app_id + app_key [34] | 识别与翻译一起替换 |
| 腾讯云同声传译 | WebSocket `wss://asr.cloud.tencent.com/asr/speech_translate/` | 16 kHz / 16 bit 单声道 pcm 或 wav，200 ms 分片，并发 5 [37] | 未找到一手数据 | 未找到一手数据 | AppID / SecretID / SecretKey [37] | 同上 |
| 火山引擎豆包同声传译 2.0 | WebSocket `wss://openspeech.bytedance.com/api/v4/ast/v2/translate` | S2S `lang_8` / S2T `lang_20` 含日语；支持 `glossary_table_id` [35] | 按语音 / 文本 token，预付费 100 万 token 包；单价未找到一手数据 [36] | 未找到一手数据 | 需火山账号 + key | 同上 |
| 阿里云 `qwen3.8-livetranslate-flash-realtime` | WebSocket（另有 AOQ / WebRTC）[32] | 60 语种互译（29 语种音频 + 文本、31 仅文本），含日语；源语种自动识别 [32] | 按 token：输入音频 7 token/秒、输出音频 12.5 token/秒；单价未找到一手数据 [32] | 未找到一手数据 | Bearer `DASHSCOPE_API_KEY` [32] | 同上；热词可当术语表（`session.translation.corpus.phrases`，≤1000）[32] |
| OpenAI（`gpt-4o-transcribe` / `gpt-4o-mini-transcribe` / `whisper-1` / realtime） | — | — | 未找到一手数据（官方指南 403）[66] | 未找到一手数据 | 需 key | 暂不评估 |
| Gemini Live transcription | — | — | 未找到一手数据（ai.google.dev 本机不可达） | 未找到一手数据 | 需 key | 同上 |
| xAI Grok voice / Groq `whisper-large-v3-turbo` | — | — | 未找到一手数据（文档 403） | 未找到一手数据 | 需 key | 同上 |

### 2.3 证据说明

- **实测口径**：所有"实测"行都是本机跑同一段音频、同一解码参数（beam_size=1、best_of=1、temperature=0.0、vad_filter=False、condition_on_previous_text=False、without_timestamps=True、word_timestamps=False）的模型推理耗时，不含 VAD / 分段与网络 [70][71]。
- **SenseVoice 的"快"来自结构**：非自回归 CTC。论文 Table 7（A800、batch 1）：10 s 音频 70 ms、RTF 0.007；Whisper-Small 518 ms、Whisper-Large-v3 1281 ms [7]。本机 CPU 实测与该比例一致（3.5 s 片段 44.5 ms vs tiny 222 ms）[71]。注意 8 线程在 ja3.5 上反而更慢（137.7 ms），建议固定 4 线程 [71]。
- **SenseVoice 的日语并不比 large-v3 好**：CommonVoice ja CER 11.96 vs Whisper-Large-v3 10.34，但明显好于 Whisper-Small 19.51 [7]；本机同一段日语的转写文本与 base 互有胜负（SenseVoice「弁当制…持っていきない場合」vs base「弁当性…持っていけない場合は」）[71]。
- **Qwen3-ASR 是 2026 年最值得注意的新候选**：Apache-2.0、含日语、支持 Streaming 与语种识别，模型卡多语种聚合 WER 低于 Whisper-large-v3（CommonVoice 9.18 vs 10.77）[11]；但卡片没有 per-language 日语 WER（表里的 "Japanese" 行属于 Qwen3-ForcedAligner 的对齐误差，不是 ASR WER）[11]。
- **本机 Apple 探针**：`SpeechTranscriber.isAvailable=true`；`installedLocales` 9 个全是英语（en_AU/CA/GB/IE/IN/NZ/SG/US/ZA）；`supportedLocales` 45 个含 ja_JP / zh_CN / zh_TW [22][71]。要用日语必须先下载语言包，下载与首次编译耗时未测。
- **未实测项**：medium / large-v3 / WhisperKit / MLX / Moonshine / Parakeet / Zipformer / Qwen3-ASR 的本机延迟都没跑，表中"估计"已注明理由；跑一轮脚本即可补齐（见第 6 节）。

## 3. 翻译模型候选

| 候选（model id / endpoint） | 运行位置 | ja→zh / en→zh 质量证据 | 单句延迟 | 价格 | 许可 / ToS | 集成成本 |
|---|---|---|---|---|---|---|
| Edge 匿名端点（现状 Tier 1）`https://edge.microsoft.com/translate/translatetext` | 云 | 未找到一手数据 | 实测整体 p50 287 ms / p90 638 ms（含网络，三层合计）[71] | 免费 | DSH 文档：无第三方 API 保证，可能限流或改格式，大陆可达性不保证 [67] | 已是现状 |
| Google 匿名端点（现状 Tier 2）`translate.googleapis.com/translate_a/single?client=gtx` | 云 | 未找到一手数据 | 同上（超时 4.5 s）[69] | 免费 | 同上 [67] | 已是现状 |
| 会话默认 LLM（现状 Tier 3，`ctx.llm.stream`，temperature 0、maxTokens 512、glossary 注入 system prompt + 译后替换）[69] | 云 | 未找到一手数据（非翻译专用评测） | 未单独实测 | 取决于会话 | 取决于 provider | 已是现状 |
| DSH `deepseek-account` / `deepseek-official`（模型固定 `deepseek-flash`，thinking off，需 sessionId） | 云 | 未找到一手数据 | 未实测 | 官方：输入缓存未命中 $0.15/M（低峰）/ $0.3（高峰），命中 $0.003 / $0.006，输出 $0.6 / $1.2；并发上限 2500 [38] | DeepSeek 官方 API 条款 | 改 `translationChain` 里的 provider，并把 sessionId 传进插件 |
| DeepSeek 官方 API（`deepseek-flash`，版本 DeepSeek-V4.1-Flash-1017）[38] | 云 | 未找到一手数据 | 未实测；`stream` 默认 false，开启后 SSE 增量返回 [39] | 同上 [38] | 同上 | 需自备 key 或走 DSH 路由 |
| NLLB-200-distilled-600M CT2 int8（`JustFrederik/nllb-200-distilled-600M-ct2-int8`，647 MB）[41][77] | 本地 CPU | 卡片无 ja→zh 单项数字；本机 20 句自造短句译文有明显赘词 / 漏译（「本日の会議はこれで終了です。」→「现在我们会结束.」）[40][71] | 实测 p50 247 ms（ja）/ 254 ms（en），p90 393 / 318 ms [71] | 免费 | **CC-BY-NC-4.0（非商用）**[40][77] | 需 CTranslate2 翻译器 + 源语言 token（`jpn_Jpan` / `eng_Latn`）与目标 `zho_Hans`；本机曾因 config 缺字段报错 [71] |
| NLLB-200-distilled-1.3B CT2 | 本地 CPU | 同上 | 估计约 500 ms（按 600M 实测 247 ms × 参数量比 2.2）[71] | 免费 | CC-BY-NC-4.0 | 同上；体积约 5.5 GB（本次 HF-Mirror 探测，未单独存档） |
| OPUS-MT en→zh（`Helsinki-NLP/opus-mt-en-zh`） | 本地 CPU | 卡片 testset BLEU 31.4（多目标变体平均，非纯 cmn_Hans）[42] | 未实测；估计 30–80 ms（理由：Marian 6 层 enc/dec ≈74M 参数，int8 CT2 应远快于 NLLB-600M 实测的 247 ms；无一手数字） | 免费 | Apache-2.0 [42] | 需自行转 CT2/ONNX（官方只发 PyTorch/TF/Flax/Rust 权重，312 MB）[42] |
| OPUS-MT ja→zh（社区）`shun89/opus-mt-ja-zh`、`lemmonyjiang/opus-mt-ja-zh-jav` | 本地 CPU | 卡片无 BLEU [43][44] | 未实测（同上估计） | 免费 | Apache-2.0 [43][44] | 同上；**官方 `Helsinki-NLP/opus-mt-ja-zh` 不存在（404）**[43] |
| PLaMo-3-Translate-0.8B-LiveSub GGUF（`yamroom/plamo-3-translate-0.8b-livesub-GGUF`，Q4_0，1097 MB）[45][77] | 本地 CPU（llama.cpp / MLX） | 卡片：828 行留出集 chrF 48.0（教师模型 47.9，requant 48.1）；ja/en→zh 字幕专用 [45] | 未实测；估计 150–400 ms / 20 token（理由：0.8B Q4_0 在 M4 上约 40–80 token/s；无一手数字） | 免费 | `other` / plamo-community-license（条款页面 JS 渲染，未取得）[45][46][77] | 需 llama.cpp 运行时与新进程；个人使用向 |
| Hunyuan-MT-7B（`tencent/Hunyuan-MT-7B`，16,077 MB）[49][77] | 本地（需 GPU） | 卡片支持 ja→zh，但本轮未取具体分数 [49] | 未实测；7B 在 CPU 上不现实 | 免费 | 未找到一手数据（API 无 license 字段）[77] | 排除（体积 / 延迟） |
| TranslateGemma（`google/translategemma-4b-it`） | 本地 | 技术报告：WMT25 10 语种对人工评测 + WMT24++ 55 语种对自动评测，摘要未给 ja→zh 数字 [47] | 未实测 | 免费 | gated（需申请）[48] | 排除（gated + 4B） |
| Azure Translator | 云 | 未找到一手数据 | 未找到一手数据 | F0：200 万字符/月免费；付费标准档单价未找到一手数据（页面为 `$-` 占位）；自定义训练 $10/M 字符 [29] | Azure 条款 | 替换 Tier 1，需 key |
| Google Cloud Translation / DeepL | 云 | 未找到一手数据 | 未找到一手数据 | 未找到一手数据（本机不可达 / 页面只有营销导航） | — | 暂不评估 |

**证据说明**
- 现状翻译 p50 287 ms / p90 638 ms 是插件日志里的端到端数字（含网络）[71]；本机 NLLB 实测 247 ms 是不含网络的纯推理，两者量级相当，但 NLLB 质量明显更差且非商用 [40][71]。
- 术语一致性目前完全靠 Tier 3 的 glossary system prompt + 译后替换 [69]；Tier 1/2 匿名端点没有术语表接口，所以"术语一致性"只有 LLM 路线能改善。
- 短句、上下文不足是字幕翻译的主要痛点：现有实现已把前文以「前文（只作参考，不要翻译）：」拼进 user 消息 [69]，这是低成本的有效缓解手段，优先保留。

## 4. 实时翻译模型

### 4.1 文本流式翻译（可接进现有架构）

- **会话 LLM 的 token 流（已确认）**：`llmTranslate` 逐段收到 `text-delta`（`if (chunk.type === 'text-delta') output += chunk.text`），但函数把整段拼完才 `return output.trim()`，宿主拿不到增量 [69]。当前文件里的行号是 `index.js:1438-1482`（lead 引用的 1262-1295 是旧版本行号）。改成边到边回调即可把"首字"提前到网络 RTT 之后 —— **本节里投入最小、收益最确定的一项**。
- **DeepSeek**：`stream` 默认 false，开启后按 SSE 增量返回 [39]；首字延迟未找到一手数据（估计 200–500 ms，理由：同类 OpenAI 兼容接口首字延迟通常在此区间，且需叠加 glossary system prompt 的 prefill；无一手数字）。计费见 [38]。
- **Qwen-MT（lite / flash / plus）**：阿里云模型列表页抓到的文本里没有 `qwen-mt` 字样 [33]，Mimi 线索中的 `qwen-mt-lite` 未能在一手页面核实 → **未找到一手数据**（是否存在流式输出、单价均未核实）。
- **Apple Translation 框架（macOS 26+，本机执行、需下载语言包）**：API 为 `TranslationSession(installedSource:target:)`、`prepareTranslation()`、`canRequestDownloads`、`translate(batch:)`（多句按到达顺序返回）、`LanguageAvailability.status(from:to:)` [23][24]；抓到的 API JSON 里**没有术语表接口**（未找到一手数据）；单句延迟未找到一手数据。调用方式：框架是 Swift API，需写一个 Swift 小工具（本仓库已有 `engine/mac-tap.swift`、`engine/mac-overlay.swift` 的先例），不能直接从 Python 调；本会话已用 `swiftc` 编译并运行了 Speech / Translation 探针，说明命令行调用可行 [71]。本机探针里 `LanguageAvailability` 的 4 组语种对查询 40 s 无返回，日语→简中语言包是否已装**未确认** [71]。
- **本地小 NMT 的单句延迟量级**：NLLB-600M CT2 int8 实测 p50 247 ms（ja）/ 254 ms（en），首块 242–260 ms，4 线程与默认线程几乎一样 [71]；OPUS-MT 未实测，估计 30–80 ms（理由见第 3 节表）。**结论：本地小 NMT 的延迟与现状 p50 287 ms 同量级甚至更低，但质量与许可（CC-BY-NC）是硬伤。**

### 4.2 同声传译 / 实时语音翻译（音频进、译文流式出）

| 模型 | 协议 | 语种（日语 / 中文） | 计费（一手） | 官方延迟 | 权重是否开放 |
|---|---|---|---|---|---|
| `qwen3.8-livetranslate-flash-realtime`（阿里云百炼） | WebSocket `wss://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/api-ws/v1/realtime?model=...`；另有 AOQ / WebRTC [32] | 60 语种互译（29 语种音频 + 文本、31 仅文本），含日语；源语种自动识别 [32] | 输入音频 7 token/秒、输出音频 12.5 token/秒；单价未找到一手数据；新用户有免费额度 [32] | 未找到一手数据（页面只给"无损同传"等质量描述）[32] | 否（仅云端 API） |
| `qwen3.5-livetranslate-flash-realtime`（同上，旧版） | 同上；源语种用 `session.input_audio_transcription.language`，输出模态字段为 `session.modalities` [32] | 同上 | 同上 | 未找到一手数据 | 否 |
| `gemini-4-live-translate`（Mimi 线索） | 未找到一手数据 | 未找到一手数据 | 未找到一手数据（ai.google.dev 本机不可达） | 未找到一手数据 | 未找到权重发布证据 |
| `gpt-realtime-translate` | Azure OpenAI Realtime WebSocket 文档的示例部署名 [65]；OpenAI 官方 speech-to-text 指南 403 [66] | 未找到一手数据 | 未找到一手数据 | 未找到一手数据 | 未找到权重发布证据 |
| 豆包同声传译 2.0（火山引擎） | WebSocket `wss://openspeech.bytedance.com/api/v4/ast/v2/translate`，`X-Api-Resource-Id: volc.service_type.10053`；页面 canonical 为 2.0，正文抓到的是 1.0 协议 [35] | S2S `lang_8` / S2T `lang_20` 含日语；支持 `glossary_table_id` [35] | 2.0 按语音 / 文本 token，预付费 100 万 token 包；单价未找到一手数据 [36] | 未找到一手数据 | 否 |
| `hunyuan-translation-lite`（腾讯，Mimi 线索） | 未找到一手数据（腾讯同传 API 文档里未出现该 model id）[37] | 未找到一手数据 | 未找到一手数据 | 未找到一手数据 | 未找到权重发布证据 |
| 百度实时语音翻译 | WebSocket `wss://aip.baidubce.com/ws/realtime_speech_trans`，app_id + app_key，pcm 8k/16k/44.1k 16 bit 单声道 [34] | 45 语种含日语 [34] | 10 元/小时；100 小时 950 元；免费测试额度 [34] | 未找到一手数据 | 否 |
| `grok-voice-latest`（xAI，Mimi 线索） | 未找到一手数据 | 未找到一手数据 | 未找到一手数据 | 未找到一手数据 | 未找到权重发布证据 |

**逐个确认"是否开放权重"**：七个里只有阿里云、火山、百度三家的一手文档被完整抓到，结论都是"只有云端 API、未见权重仓库"；Gemini / OpenAI / 腾讯 / xAI 四家连官方页面都没抓到，只能写"未找到权重发布的证据"[32][35][37][65][66]。

### 4.3 可以本地部署的流式语音翻译

| 模型 | 许可 | 规模 / 体积 | 语向 | 是否真流式 | Apple M4 24 GB 可行性 |
|---|---|---|---|---|---|
| SeamlessM4T v2 large（`facebook/seamless-m4t-v2-large`） | CC-BY-NC-4.0 [57] | 2.3B；仓库 29,883 MB [57] | 含 jpn→cmn | 否（离线；流式版见下） | 官方卡片明确"不建议在 CPU 上运行"[58]；fairseq2 依赖重 |
| SeamlessStreaming（`facebook/seamless-streaming`） | CC-BY-NC-4.0 [58] | 2.5B；8,035 MB [58] | 96 语种流式 ASR；101 源语言语音同传；96 目标语言文本输出；36 目标语言语音输出 [58] | 是（SimulEval 评估）[58] | 官方"不建议 CPU"[58]；估计不可行（理由：2.5B + fairseq2，无 Apple Silicon 支持声明） |
| NVIDIA Riva | 商业 / 开源混合 | 服务端 | 多语种 | 是 | **不可用**：服务端要求 Linux x86_64 或 Linux aarch64（L4T / Jetson），首选 NVIDIA GPU；客户端不需要本地 GPU [60][61] |
| whisper_streaming（ufal） | MIT（作者注明 SimulStreaming 已改 MIT）[59] | 依赖 Whisper 权重 | `--task translate` 的目标语言固定为 en [59] | 是（LocalAgreement-n）[59] | 可跑，但**只能译成英文**，不出中文 [59] |
| Hy-SimulMT-30B-A3B（腾讯混元，2026） | Apache-2.0 [50][77] | 30B-A3B；GGUF Q8_0 33,312 MB / Q4_K_M 19,747 MB [51] | 中英双向语音同传（**无日语**）[50] | 是；RealSI 长音频 StreamLAAL ≈3 s [50] | 官方要求 Linux + NVIDIA GPU + CUDA，BF16 约 57 GiB；llama.cpp 支持在 PR #31198，**尚未合并**且仅 `llama-mtmd-cli` [50]。估计不可行（19.7 GB 权重 + 未合并分支 + 音频编码器） |
| Babelfish-SimulST（Timekettle，2026-11-30） | Apache-2.0 [52][77] | 30B-A3B；GGUF Q8_0 32.5 GB / Q4_K_M 18.6 GB + 1.2 GB 音频编码器 [52] | en↔zh（**无日语**）[52] | 是；LAAL 1.50–1.92 s（en→zh）[52][53] | 官方 llama.cpp 构建命令用 `-DGGML_CUDA=ON` [52]；Apple Silicon 需自行做 Metal 构建，未验证。估计不可行 |
| Hibiki-Zero（Kyutai，2026-02-12） | 未找到一手数据（HF API 无 license 字段）[54][77] | 3B；6.6 GB（hibiki 6.26 GB + mimi 0.39 GB）[54] | fr/es/pt/de→en（**目标只有英语**）[54][55][56] | 是（12.5 Hz 帧率）[54] | 不适用（语向不符） |
| Canary-1b-flash（NVIDIA） | CC-BY-4.0，可商用 [62] | 883M；RTFx >1000 [62] | 仅 en/de/es/fr；AST 方向 en↔de/es/fr [62] | 否（离线） | 不适用（无中日） |
| `owaski/Open-LiveTranslate-v0-En-Zh`（InfiniSST，Qwen3-Omni-30B-A3B 微调） | Apache-2.0 [63][77] | 70,544 MB [63] | en→zh（**无日语**）[63] | 是 | 不适用（30B-A3B） |
| `Singlate/Singlate-Realtime-Translate-KoEn-1.7B`（2026） | CC-BY-NC-4.0 [77] | 1.7B；3,574 MB [77] | ko↔en [64] | 未核实 | 不适用（语向不符） |

**2026 年新出的开源同传模型**（用户知识截止 2026-06 之后）：Hy-SimulMT（腾讯，Apache-2.0，中英）[50]、Babelfish-SimulST（Timekettle，Apache-2.0，en↔zh）[52]、Hibiki-Zero（Kyutai，3B，→en）[54]、Open-LiveTranslate-v0-En-Zh（InfiniSST，en→zh）[63]、Singlate-Realtime-Translate-KoEn-1.7B（ko↔en）[64]；文本侧还有 PLaMo LiveSub（ja/en→zh 字幕）[45] 与 TranslateGemma（gated）[47][48]。**没有一个同时满足"日语→中文 + 能在 24 GB M4 上实时跑 + 许可可商用"。**

**本地拼装方案（唯一现实路线）**：流式识别 + 本地文本翻译。
- 识别侧：现有 faster-whisper 草稿流（实测 tiny 222 ms / 3.5 s 片段）[71]；更好的草稿层是 SenseVoice int8（44.5 ms）[71] 或流式 Zipformer 多语种（未实测）[74]；Apple `SpeechTranscriber` 需要日语语言包（本机未装）[22][71]。
- 翻译侧：NLLB-600M CT2 int8 实测 p50 247 ms（CC-BY-NC，非商用）[40][71]；OPUS-MT 估计 30–80 ms（Apache-2.0，需自行转 CT2）[42][43][44]；PLaMo LiveSub GGUF 估计 150–400 ms（许可条款未取得）[45]。
- 合计单句延迟量级：草稿 50–220 ms + 翻译 30–400 ms ≈ 100–600 ms，与现状 p50 287 ms 同量级；**瓶颈不在延迟，在许可与质量**。

## 5. 不推荐 / 排除项

- `distil-whisper` 全系列：English-only，日语不可用 [5]。
- faster-whisper medium / large-v3 / large-v3-turbo：实测或估计延迟 3–5 s / 8–12 s / 4.6 s，远超 700 ms 预算 [71]。
- Moonshine 非流式 ja 量化包：许可为 `other`（非商用 Moonshine Community License）[14][16][77]。
- SeamlessM4T v2 / SeamlessStreaming：CC-BY-NC-4.0，且官方不建议 CPU 运行 [57][58]。
- NVIDIA Riva：必须 NVIDIA GPU / Linux，Apple M4 不可用 [60][61]。
- whisper_streaming 的 translate 任务：目标语言固定为英文，出不了中文 [59]。
- NLLB-200 全系列：CC-BY-NC-4.0，非商用 [40][77]。
- Hy-SimulMT / Babelfish-SimulST：30B-A3B（GGUF 19–33 GB）+ CUDA 依赖 + 无日语 [50][52]。
- Hibiki-Zero / Canary-1b-flash / Open-LiveTranslate / Singlate：语向不含 ja→zh 或 en→zh [54][62][63][64]。
- TranslateGemma：gated，需申请 [48]。
- 日语微调 CT2（`TransWithAI/whisper-ja-1.5B-ct2`）：无许可字段、无一手 WER、3 GB 权重、估计 >4 s [18][77]。
- 匿名 Bing / Google 端点：DSH 文档明示无第三方 API 保证、可能限流或改格式、大陆可达性不保证 [67] —— 不建议继续作为长期 Tier 1。
- 云端识别（Deepgram / AssemblyAI / Azure / 百度 / 腾讯 / 火山 / 阿里云）：都要 key 与持续费用，且官方都没有公布端到端延迟；在没有实测前不建议替换本地识别 [25][27][28][30][34][35][37]。
- OpenAI / Gemini / xAI / Groq / DeepL / Google Cloud：本轮一手页面 403 或不可达，价格与协议均为未找到一手数据 [66]。

## 6. 落地建议

**第 0 步（半天，零风险）**：把 `llmTranslate` 的 `text-delta` 改成边到边回调（`index.js:1438-1482`），让草稿翻译可以流式上屏；测量"首字延迟"与"整段延迟"两个指标 [69]。

**第 1 步（1 天）**：草稿层试 SenseVoice-Small int8。
- 依赖：插件 venv `pip install sherpa-onnx`（本机已验证 2.0.4 可用）[71]；下载 `sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17.tar.bz2`（163 MB）[9]。
- 改动：`engine/engine.py` 的 `LocalAsr`（`engine/engine.py:221-286`）新增 `--asr-draft-engine sensevoice` 分支，用 `sherpa_onnx.OfflineRecognizer.from_sense_voice(model=..., tokens=..., num_threads=4, use_itn=True, language=...)`，保持 `transcribe()` 入参 / 出参不变 [70]。
- 测量：同一段真实会议录音（不是 test_wavs）上，草稿 p50/p90、最终 p50/p90、日语 CER（与 base 对比）、是否出现"每 360 ms 重跑整段"的重复开销。

**第 2 步（半天）**：最终层灰度 `--asr-repo Systran/faster-whisper-small`（483.5 MB）[2]，按片段长度分流：≤2 s 用 base，>2 s 用 small；测量 p90 是否仍在可接受范围（实测 3.5 s 片段 1.66 s）[71]。

**第 3 步（半天）**：翻译 Tier 1 换 DSH `deepseek-flash` 路由（thinking off，需 sessionId），保留 glossary system prompt 与译后替换 [69]；测量 p50/p90、首字延迟、术语命中率（用现有 glossary 的 20 个词条做 A/B）。若延迟超预算，退回"匿名端点 + LLM 兜底"的现状配置。

**第 4 步（可选，1–2 天）**：Qwen3-ASR-0.6B int8（879 MB 包）[9][11] 跑一次本机延迟与日语质量，因为它同时带来语种识别（可恢复 `--lang auto`）；或用流式 Zipformer 多语种（340 MB）[74] 做真正的流式草稿。

**第 5 步（可选）**：本地文本翻译做一次性评估：OPUS-MT（需自行转 CT2）与 PLaMo LiveSub GGUF（需 llama.cpp），各自量单句延迟与 20 句术语一致性；注意 NLLB 的 CC-BY-NC 限制 [40][42][45]。

**测量口径建议**：所有对比都用同一段 ≥5 分钟真实会议录音 + 同一份人工标注（至少 100 句），指标为 CER/WER（识别）、术语命中率与人工 1–5 分（翻译）、p50/p90 延迟（分段统计）。

## 7. 来源

[1] faster-whisper README（CT2 运行时、解码参数、基准表；**当前版本已无模型体积 / 许可表**）— https://github.com/SYSTRAN/faster-whisper
[2] Systran/faster-whisper-small（HF-Mirror 文件清单：model.bin 483,546,902 B）— https://hf-mirror.com/Systran/faster-whisper-small
[3] deepdml/faster-whisper-large-v3-turbo-ct2（HF-Mirror 文件清单：model.bin 1,617,884,929 B）— https://hf-mirror.com/deepdml/faster-whisper-large-v3-turbo-ct2
[4] openai/whisper-large-v3 模型卡 — https://huggingface.co/openai/whisper-large-v3
[5] distil-whisper/distil-large-v3 模型卡（English-only、MIT）— https://huggingface.co/distil-whisper/distil-large-v3
[6] FunAudioLLM/SenseVoiceSmall 模型卡（`other`/model-license、40 万小时、70 ms/10 s、50+ 语种）— https://huggingface.co/FunAudioLLM/SenseVoiceSmall
[7] SenseVoice 论文 arXiv:2407.04051（Table 6 多语种 WER/CER、Table 7 延迟与 RTF）— https://arxiv.org/abs/2407.04051
[8] FunASR Model Open Source License Agreement v1.1 — https://github.com/modelscope/FunASR/blob/main/MODEL_LICENSE
[9] sherpa-onnx asr-models 发布包（资产清单与字节数）— https://github.com/k2-fsa/sherpa-onnx/releases/tag/asr-models
[10] sherpa-onnx Qwen3-ASR 文档（支持的模型与语种表）— https://k2-fsa.github.io/sherpa/onnx/qwen3-asr/index.html
[11] Qwen/Qwen3-ASR-1.7B 模型卡（30 语言 + 22 方言、Offline/Streaming、WER 表、语种识别、Apache-2.0；技术报告 arXiv:2601.21337）— https://huggingface.co/Qwen/Qwen3-ASR-1.7B
[12] moonshine-ai/moonshine-streaming-small-ja 模型卡（MIT、fleurs_ja CER 7.99、reazonspeech_ja CER 26.31、~80 ms lookahead）— https://huggingface.co/moonshine-ai/moonshine-streaming-small-ja
[13] moonshine-ai/moonshine-streaming-tiny-ja 模型卡（MIT、27.0M）— https://huggingface.co/moonshine-ai/moonshine-streaming-tiny-ja
[14] moonshine-ai/moonshine-tiny-ja 模型卡（`other`、与 whisper tiny/medium 的对比表）— https://huggingface.co/moonshine-ai/moonshine-tiny-ja
[15] moonshine-ai/moonshine-streaming-small 模型卡（English only）— https://huggingface.co/moonshine-ai/moonshine-streaming-small
[16] Moonshine README（MIT 默认；非英语非流式模型为非商用许可）— https://github.com/moonshine-ai/moonshine
[17] nvidia/parakeet-tdt_ctc-0.6b-ja 模型卡（CC-BY-4.0）— https://huggingface.co/nvidia/parakeet-tdt_ctc-0.6b-ja
[18] TransWithAI/whisper-ja-1.5B-ct2（HF-Mirror）— https://hf-mirror.com/TransWithAI/whisper-ja-1.5B-ct2
[19] zh-plus/faster-whisper-large-v2-japanese-5k-steps（HF-Mirror）— https://hf-mirror.com/zh-plus/faster-whisper-large-v2-japanese-5k-steps
[20] argmaxinc/whisperkit-coreml（large-v3-turbo TextDecoder 1813 MB）— https://huggingface.co/argmaxinc/whisperkit-coreml
[21] mlx-community/whisper-large-v3-turbo（fp16 1614 MB）— https://huggingface.co/mlx-community/whisper-large-v3-turbo
[22] Apple SpeechTranscriber（supportedLocales / installedLocales / isAvailable）— https://developer.apple.com/documentation/speech/speechtranscriber
[23] Apple TranslationSession（init(installedSource:target:)、prepareTranslation、canRequestDownloads、translate(batch:)）— https://developer.apple.com/documentation/translation/translationsession
[24] Apple LanguageAvailability（status(from:to:)）— https://developer.apple.com/documentation/translation/languageavailability
[25] Deepgram 定价（Streaming：Nova-3 Multilingual $0.0058/min、Flux Multilingual $0.0078/min、$200 credit）— https://deepgram.com/pricing
[26] Deepgram 模型与语种（flux-general-multi 含 ja；Nova-3 语种表含 Japanese）— https://developers.deepgram.com/docs/models-languages-overview
[27] AssemblyAI 定价（STT-3.7 $0.21/h、Universal-2 $0.15/h、Keyterms $0.05/h）— https://www.assemblyai.com/pricing
[28] Azure Speech 定价（F0：实时转写 5 小时/月、语音翻译 5 小时/月）— https://azure.microsoft.com/en-us/pricing/details/cognitive-services/speech-services/
[29] Azure Translator 定价（F0：200 万字符/月；自定义训练 $10/M 字符）— https://azure.microsoft.com/en-us/pricing/details/cognitive-services/translator/
[30] 阿里云 paraformer-realtime-v2（中/英/日/韩、language_hints、热词、0.00024 元/秒、RPM 1200）— https://help.aliyun.com/zh/model-studio/paraformer-realtime-v2
[31] 阿里云 paraformer 实时识别 API 参考 — https://help.aliyun.com/zh/model-studio/paraformer-real-time-speech-recognition-api-reference
[32] 阿里云 实时音视频翻译（`qwen3.8-livetranslate-flash-realtime` / `qwen3.5-…`、WebSocket 端点、60 语种、热词、7/12.5 token 每秒音频）— https://help.aliyun.com/zh/model-studio/qwen3-5-livetranslate-flash-realtime
[33] 阿里云 百炼模型列表（抓取文本中无 qwen-mt）— https://help.aliyun.com/zh/model-studio/models
[34] 百度智能云 语音技术文档（实时语音翻译 API / 计费）— https://cloud.baidu.com/doc/SPEECH/index.html
[35] 火山引擎 同声传译 API 文档（WebSocket、lang_8/lang_20、glossary_table_id）— https://docs.volcengine.com/docs/doubao-voice/simultaneous-interpretation2-0-api-access-documentation
[36] 火山引擎 语音计费（2.0 按 token、100 万 token 预付费包）— https://docs.volcengine.com/docs/doubao-voice/billing-overview
[37] 腾讯云 同声传译（WebSocket、16 kHz/16 bit、200 ms 分片、并发 5）— https://cloud.tencent.com/document/product/1093/35686
[38] DeepSeek 定价（deepseek-flash / DeepSeek-V4.1-Flash-1017，输入输出与缓存价、并发上限）— https://api-docs.deepseek.com/quick_start/pricing
[39] DeepSeek Chat API（`stream` 默认 false、SSE 增量）— https://api-docs.deepseek.com/api/create-chat-completion
[40] facebook/nllb-200-distilled-600M 模型卡（CC-BY-NC-4.0）— https://huggingface.co/facebook/nllb-200-distilled-600M
[41] JustFrederik/nllb-200-distilled-600M-ct2-int8（HF-Mirror）— https://hf-mirror.com/JustFrederik/nllb-200-distilled-600M-ct2-int8
[42] Helsinki-NLP/opus-mt-en-zh 模型卡（Apache-2.0、BLEU 31.4、312 MB 权重）— https://huggingface.co/Helsinki-NLP/opus-mt-en-zh
[43] shun89/opus-mt-ja-zh（HF-Mirror；Apache-2.0；官方 Helsinki-NLP/opus-mt-ja-zh 为 404）— https://hf-mirror.com/shun89/opus-mt-ja-zh
[44] lemmonyjiang/opus-mt-ja-zh-jav（HF-Mirror；Apache-2.0；JAV 领域）— https://hf-mirror.com/lemmonyjiang/opus-mt-ja-zh-jav
[45] yamroom/plamo-3-translate-0.8b-livesub-GGUF 模型卡（chrF 48.0 / 47.9 / 48.1、plamo-community-license）— https://huggingface.co/yamroom/plamo-3-translate-0.8b-livesub-GGUF
[46] PLaMo Community License（页面 JS 渲染，条款未取得）— https://plamo.preferredai.jp/info/plamo-community-license-en
[47] TranslateGemma 技术报告 arXiv:2601.09012 — https://arxiv.org/abs/2601.09012
[48] google/translategemma-4b-it（gated）— https://huggingface.co/google/translategemma-4b-it
[49] tencent/Hunyuan-MT-7B 模型卡 — https://huggingface.co/tencent/Hunyuan-MT-7B
[50] tencent/Hy-SimulMT-30B-A3B 模型卡（Apache-2.0、中英、StreamLAAL ≈3 s、CUDA 要求、llama.cpp PR #31198 未合并）— https://huggingface.co/tencent/Hy-SimulMT-30B-A3B
[51] tencent/Hy-SimulMT-30B-A3B-GGUF（HF-Mirror；Q8_0 33,312 MB / Q4_K_M 19,747 MB）— https://hf-mirror.com/tencent/Hy-SimulMT-30B-A3B-GGUF
[52] timekettle/Babelfish-SimulST 模型卡（Apache-2.0、en↔zh、LAAL 1.50–1.92 s、GGUF 体积、`-DGGML_CUDA=ON`）— https://huggingface.co/timekettle/Babelfish-SimulST
[53] Babelfish 技术报告 arXiv:2611.37088 — https://arxiv.org/abs/2611.37088
[54] kyutai/hibiki-zero-3b-pytorch-bf16 模型卡（3B、12.5 Hz、fr/es/pt/de→en）— https://huggingface.co/kyutai/hibiki-zero-3b-pytorch-bf16
[55] Kyutai Hibiki-Zero 博客 — https://kyutai.org/blog/2026-02-12-hibiki-zero
[56] Hibiki-Zero 论文 arXiv:2602.11072v1 — https://arxiv.org/abs/2602.11072v1
[57] facebook/seamless-m4t-v2-large 模型卡（CC-BY-NC-4.0、2.3B）— https://huggingface.co/facebook/seamless-m4t-v2-large
[58] facebook/seamless-streaming 模型卡（CC-BY-NC-4.0、2.5B、96/101/96/36 语种、不建议 CPU）— https://huggingface.co/facebook/seamless-streaming
[59] ufal/whisper_streaming（LocalAgreement-n、translate 目标固定 en、SimulStreaming 改 MIT）— https://github.com/ufal/whisper_streaming
[60] NVIDIA Riva support matrix（Linux x86_64 / aarch64、首选 NVIDIA GPU）— https://docs.nvidia.com/deeplearning/riva/user-guide/docs/support-matrix/support-matrix.html
[61] NVIDIA Riva quick start（Jetson / L4T、nvidia runtime）— https://docs.nvidia.com/deeplearning/riva/user-guide/docs/quick-start-guide.html
[62] nvidia/canary-1b-flash 模型卡（CC-BY-4.0、883M、en/de/es/fr、RTFx >1000）— https://huggingface.co/nvidia/canary-1b-flash
[63] owaski/Open-LiveTranslate-v0-En-Zh 模型卡（Apache-2.0、InfiniSST、en→zh、70,544 MB）— https://huggingface.co/owaski/Open-LiveTranslate-v0-En-Zh
[64] Singlate/Singlate-Realtime-Translate-KoEn-1.7B — https://huggingface.co/Singlate/Singlate-Realtime-Translate-KoEn-1.7B
[65] Azure OpenAI Realtime WebSocket（示例部署名 `gpt-realtime-translate`）— https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/realtime-audio-websockets
[66] OpenAI speech-to-text 指南（HTTP 403，未能抓取）— https://developers.openai.com/api/docs/guides/speech-to-text
[67] DSH translator 服务文档（随 DSH 分发，路径未找回）原文："These unofficial browser endpoints have no supported third-party API guarantee. They may rate-limit requests, become unavailable or change response formats. Availability from mainland China depends on the user's network; the service guarantees no region-wide connectivity."
[68] Mimi provider-setup（本地线索，核对日期 2026-10；结论均回溯到各家官方文档）— research/repos/Mimi/docs/provider-setup.zh-CN.md
[69] 本仓库 index.js（`translateText` 1307-1345、`runTranslationEngine` 1411-1431、`llmTranslate` 1438-1482、草稿翻译 1238、最终段 1285-1292）— index.js
[70] 本仓库 engine/engine.py（`LocalAsr` 221-286、CLI 默认值 1225-1228）— engine/engine.py
[71] 本机实测（本次会话；脚本与 JSON 位于 `/tmp/measure`，未写入仓库）
[72] ggml-org/Qwen3-ASR-0.6B-GGUF（HF-Mirror；Q8_0 805 MB + mmproj 214 MB）— https://hf-mirror.com/ggml-org/Qwen3-ASR-0.6B-GGUF
[73] mlx-community/Qwen3-ASR-0.6B-8bit（1011 MB）— https://huggingface.co/mlx-community/Qwen3-ASR-0.6B-8bit
[74] csukuangfj/sherpa-onnx-streaming-zipformer-ar_en_id_ja_ru_th_vi_zh-2025-02-10（HF-Mirror；340 MB）— https://hf-mirror.com/csukuangfj/sherpa-onnx-streaming-zipformer-ar_en_id_ja_ru_th_vi_zh-2025-02-10
[75] FunAudioLLM/SenseVoiceSmall-GGUF（llama.cpp 运行时）— https://huggingface.co/FunAudioLLM/SenseVoiceSmall-GGUF
[76] FunASR llama.cpp runtime — https://github.com/modelscope/FunASR/tree/main/runtime/llama.cpp
[77] HF-Mirror models API（`cardData.license` 与仓库合计体积，2026-12-11 探测）— https://hf-mirror.com/api/models/{repo}

---

**未找到一手数据的项目汇总**（避免误读）：OpenAI / Gemini / xAI / Groq / DeepL / Google Cloud 的模型 id、价格、协议与延迟；Qwen-MT 的 model id、价格与流式支持；Azure Speech 与 Azure Translator 的付费单价；腾讯与火山同传的单价；Qwen3-ASR 的 per-language 日语 WER；SenseVoice 模型卡的 per-language WER（表格为图片）；Apple Translation 的术语表接口与单句延迟；Whisper medium / large-v3 的 per-language WER；各云端 ASR 的端到端延迟；`TransWithAI` 与流式 Zipformer 的许可；Hunyuan-MT-7B 与 Hibiki-Zero 的许可；PLaMo Community License 条款。
