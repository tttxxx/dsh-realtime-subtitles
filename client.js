window.__ModuleLoader__.load({
  id: 'dsh-realtime-subtitles',
  factory(require) {
    const React = require('react')
    const { useCallback, useEffect, useState } = React
    const h = React.createElement

    const NS = 'realtimeSubtitles'
    const ROUTE = '/api/realtime-subtitles'

    const DICTIONARIES = {
      zh: {
        'panel.label': '实时字幕',
        'page.title': '实时字幕',
        'page.subtitle': '跟随电脑里播放的视频声音，实时识别日语或英语并翻译成中文字幕。',
        'status.idle': '未启动',
        'status.preparing': '准备中',
        'status.listening': '正在监听',
        'status.error': '需要注意',
        'action.start': '开始字幕',
        'action.stop': '停止',
        'action.retry': '重试',
        'field.source': '视频语言',
        'field.target': '字幕语言',
        'field.overlay': '桌面悬浮字幕',
        'field.overlayHint': '字幕会浮在播放器上方，鼠标可以穿透。',
        'field.fontSize': '字号',
        'field.position': '位置',
        'field.engine': '翻译引擎',
        'field.llm': '翻译模型',
        'engine.auto': '智能（草稿 Bing，终稿模型优先）',
        'engine.bing': 'Bing',
        'engine.google': 'Google',
        'engine.llm': '仅用模型',
        'engine.llm-bing': '全部用模型，失败用 Bing',
        'engine.bing-llm': 'Bing 优先，失败用模型',
        'engine.custom': '自定义（配置）',
        'llm.follow': '跟随会话默认',
        'llm.defaultOption': '跟随会话默认（{model}）',
        'llm.modelOption': '{name}（{id}）',
        'llm.unavailable': '模型服务不可用',
        'llm.staleHost': '插件未重启，请重启实时字幕插件',
        'llm.none': '没有可选模型',
        'field.llmSource': '模型来源',
        'llmSource.harness': 'DSH 模型',
        'llmSource.custom': '自定义端点',
        'endpoint.baseUrl': '基础地址',
        'endpoint.model': '模型名',
        'endpoint.key': 'API key',
        'endpoint.keyStored': '已保存，留空保留',
        'endpoint.keyOptional': '可留空',
        'endpoint.testSave': '测试并保存',
        'endpoint.save': '保存',
        'endpoint.clearKey': '清除密钥',
        'endpoint.testing': '正在测试…',
        'endpoint.saved': '已保存并启用',
        'endpoint.tested': '测试通过，已保存并启用',
        'endpoint.keyCleared': '已清除密钥',
        'endpoint.hint': 'OpenAI 兼容接口，地址形如 https://主机/v1；密钥只存在本机。',
        'overlay.on': '开',
        'overlay.off': '关',
        'source.ja': '日语',
        'source.en': '英语',
        'target.zh': '简体中文',
        'target.en': '英语',
        'position.bottom': '底部',
        'position.top': '顶部',
        'hint.title': '三步开始',
        'hint.step1': '在电脑上打开并播放日语或英语视频。',
        'hint.step2': '点击“开始字幕”，首次使用会准备本地语音模型。',
        'hint.step3': '译文会显示在下方，并同步浮在播放器上方。',
        'hint.note': '声音来自系统扬声器，不需要麦克风；请让视频声音正常外放。',
        'live.title': '字幕流',
        'live.empty': '还没有识别到语音。开始播放视频后，字幕会出现在这里。',
        'live.listening': '正在聆听视频里的说话声…',
        'live.pending': '识别中',
        'live.liveTranslation': '实时翻译',
        'live.translating': '翻译中',
        'live.sourceOnly': '仅原文',
        'live.clear': '清空',
        'prep.title': '正在准备本地语音模型',
        'prep.downloading': '下载语音模型',
        'prep.verifying': '校验模型文件',
        'prep.loading': '加载识别引擎',
        'prep.checking': '检查本地缓存',
        'prep.ready': '模型已就绪',
        'prep.firstUse': '首次使用需要下载 Whisper tiny/base 模型（约 220 MB），之后启动会直接复用缓存。',
        'prep.step.check': '检查缓存',
        'prep.step.model': '语音模型',
        'prep.step.vad': '人声检测',
        'prep.step.verify': '完整性校验',
        'prep.step.load': '加载引擎',
        'error.title': '字幕暂时不可用',
        'error.generic': '发生未知错误，请重试。',
        'device.system': '系统扬声器',
        'device.vad': '人声检测',
        'device.python': '音频引擎',
        'glossary.title': '术语表',
        'glossary.hint': '每行一条：原词=译名；# 开头为注释。译文会按术语表强制替换，同时注入翻译提示词。',
        'glossary.placeholder': 'Hollow Knight=空洞骑士\n猫=猫咪',
        'glossary.save': '保存术语表',
        'glossary.saving': '保存中…',
        'glossary.saved': '已保存',
        'glossary.count': '术语',
        'glossary.loadFailed': '读取术语表失败',
        'glossary.saveFailed': '保存术语表失败',
        'glossary.line': '第',
        'glossary.lineEnd': '行',
        'glossary.error.missing-separator': '缺少 “=”，应写成 原词=译名',
        'glossary.error.missing-source': '缺少原词',
        'glossary.error.missing-target': '缺少译名',
        'glossary.error.too-many': '术语太多（上限 500 条）',
        'instruction.title': '翻译指令',
        'instruction.hint': '模型翻译每一行时都会读到这段指令。改动保存后，下一行起生效。',
        'instruction.save': '保存指令',
        'instruction.saving': '保存中…',
        'instruction.saved': '已保存',
        'instruction.reset': '恢复默认',
        'instruction.resetDone': '已恢复默认指令',
        'instruction.custom': '使用自定义指令',
        'instruction.default': '使用默认指令',
        'instruction.loadFailed': '读取指令失败',
        'instruction.saveFailed': '保存指令失败',
        'instruction.staleHost': '插件未重启，请重启实时字幕插件',
        'footer.note': '本地识别 · 匿名翻译 · 音频不会上传',
        'empty.badge': '实时',
      },
      en: {
        'panel.label': 'Live subtitles',
        'page.title': 'Live subtitles',
        'page.subtitle': 'Follow video audio playing on this computer, recognize Japanese or English speech, and translate it into Chinese subtitles in real time.',
        'status.idle': 'Idle',
        'status.preparing': 'Preparing',
        'status.listening': 'Listening',
        'status.error': 'Needs attention',
        'action.start': 'Start subtitles',
        'action.stop': 'Stop',
        'action.retry': 'Retry',
        'field.source': 'Video language',
        'field.target': 'Subtitle language',
        'field.overlay': 'Desktop overlay',
        'field.overlayHint': 'Subtitles float above the player and let clicks pass through.',
        'field.fontSize': 'Font size',
        'field.position': 'Position',
        'field.engine': 'Translation engine',
        'field.llm': 'Translation model',
        'engine.auto': 'Smart (Bing drafts, model finals)',
        'engine.bing': 'Bing',
        'engine.google': 'Google',
        'engine.llm': 'Model only',
        'engine.llm-bing': 'Model for every line, Bing as fallback',
        'engine.bing-llm': 'Bing first, model as fallback',
        'engine.custom': 'Custom (config)',
        'llm.follow': 'Session default',
        'llm.defaultOption': 'Session default ({model})',
        'llm.modelOption': '{name} ({id})',
        'llm.unavailable': 'Model service unavailable',
        'llm.staleHost': 'Plugin not restarted: restart Live Subtitles',
        'llm.none': 'No models available',
        'field.llmSource': 'Model source',
        'llmSource.harness': 'DSH model',
        'llmSource.custom': 'Custom endpoint',
        'endpoint.baseUrl': 'Base URL',
        'endpoint.model': 'Model name',
        'endpoint.key': 'API key',
        'endpoint.keyStored': 'Stored; leave empty to keep',
        'endpoint.keyOptional': 'Optional',
        'endpoint.testSave': 'Test and save',
        'endpoint.save': 'Save',
        'endpoint.clearKey': 'Clear key',
        'endpoint.testing': 'Testing…',
        'endpoint.saved': 'Saved and in use',
        'endpoint.tested': 'Test passed, saved and in use',
        'endpoint.keyCleared': 'Key cleared',
        'endpoint.hint': 'OpenAI-compatible API, e.g. https://host/v1. The key stays on this machine.',
        'overlay.on': 'On',
        'overlay.off': 'Off',
        'source.ja': 'Japanese',
        'source.en': 'English',
        'target.zh': 'Simplified Chinese',
        'target.en': 'English',
        'position.bottom': 'Bottom',
        'position.top': 'Top',
        'hint.title': 'Start in three steps',
        'hint.step1': 'Open and play a Japanese or English video on this computer.',
        'hint.step2': 'Choose Start subtitles. The first run prepares a local speech model.',
        'hint.step3': 'Translations appear below and float above the video player.',
        'hint.note': 'Audio is captured from the system speakers, not the microphone. Keep the video audible.',
        'live.title': 'Subtitle stream',
        'live.empty': 'No speech detected yet. Subtitles will appear here once the video starts.',
        'live.listening': 'Listening to the video…',
        'live.pending': 'Recognizing',
        'live.liveTranslation': 'Live translation',
        'live.translating': 'Translating',
        'live.sourceOnly': 'Source only',
        'live.clear': 'Clear',
        'prep.title': 'Preparing the local speech model',
        'prep.downloading': 'Downloading speech model',
        'prep.verifying': 'Verifying model files',
        'prep.loading': 'Loading recognizer',
        'prep.checking': 'Checking the local cache',
        'prep.ready': 'Model ready',
        'prep.firstUse': 'The first run downloads the Whisper tiny/base models (~220 MB). Later starts reuse the cache.',
        'prep.step.check': 'Cache check',
        'prep.step.model': 'Speech model',
        'prep.step.vad': 'Voice detection',
        'prep.step.verify': 'Integrity check',
        'prep.step.load': 'Load engine',
        'error.title': 'Subtitles are unavailable',
        'error.generic': 'An unexpected error occurred. Try again.',
        'device.system': 'System speakers',
        'device.vad': 'Voice detection',
        'device.python': 'Audio engine',
        'glossary.title': 'Glossary',
        'glossary.hint': 'One pair per line, source=target. Lines starting with # are comments. The table is forced onto the translation and injected into the prompt.',
        'glossary.placeholder': 'Hollow Knight=Hollow Knight\n猫=cat',
        'glossary.save': 'Save glossary',
        'glossary.saving': 'Saving…',
        'glossary.saved': 'Saved',
        'glossary.count': 'Terms',
        'glossary.loadFailed': 'Could not load the glossary',
        'glossary.saveFailed': 'Could not save the glossary',
        'glossary.line': 'Line',
        'glossary.lineEnd': '',
        'glossary.error.missing-separator': 'Missing “=”, expected source=target',
        'glossary.error.missing-source': 'Missing source term',
        'glossary.error.missing-target': 'Missing target term',
        'glossary.error.too-many': 'Too many terms (limit 500)',
        'instruction.title': 'Translation instruction',
        'instruction.hint': 'The model reads this before every line it translates. A saved change applies from the next line.',
        'instruction.save': 'Save instruction',
        'instruction.saving': 'Saving…',
        'instruction.saved': 'Saved',
        'instruction.reset': 'Restore default',
        'instruction.resetDone': 'Default instruction restored',
        'instruction.custom': 'Custom instruction in use',
        'instruction.default': 'Default instruction in use',
        'instruction.loadFailed': 'Could not load the instruction',
        'instruction.saveFailed': 'Could not save the instruction',
        'instruction.staleHost': 'Plugin not restarted: restart Live Subtitles',
        'footer.note': 'Local recognition · anonymous translation · audio never uploaded',
        'empty.badge': 'Live',
      },
    }

    const CSS = `
.rts-page{height:100%;overflow:auto;box-sizing:border-box;padding:28px 32px 56px;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-base);}
.rts-shell{width:100%;max-width:1080px;margin:0 auto;}
.rts-header{display:flex;align-items:flex-start;gap:16px;margin-bottom:24px;}
.rts-mark{width:44px;height:44px;border-radius:13px;display:flex;align-items:center;justify-content:center;flex:none;background:linear-gradient(145deg,#2f7df6,#7b5cff);color:#fff;box-shadow:0 8px 22px rgba(47,125,246,.28);}
.rts-heading{min-width:0;flex:1;}
.rts-title{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:0;font-size:22px;line-height:30px;font-weight:650;letter-spacing:-.01em;}
.rts-subtitle{margin:5px 0 0;font-size:13px;line-height:21px;color:var(--dsw-alias-label-secondary);max-width:760px;}
.rts-badge{display:inline-flex;align-items:center;height:20px;padding:0 7px;border-radius:5px;font-size:10px;font-weight:650;letter-spacing:.08em;text-transform:uppercase;color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-button-ghost-active-fill);border:1px solid var(--dsw-alias-border-l1);}
.rts-status{display:inline-flex;align-items:center;gap:7px;height:28px;padding:0 11px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);font-size:12px;line-height:1;color:var(--dsw-alias-label-secondary);white-space:nowrap;}
.rts-dot{width:7px;height:7px;border-radius:50%;background:var(--dsw-alias-state-idle-primary);flex:none;}
.rts-status[data-phase=listening] .rts-dot{background:var(--dsw-alias-state-success-primary);box-shadow:0 0 0 4px color-mix(in srgb,var(--dsw-alias-state-success-primary) 15%,transparent);}
.rts-status[data-phase=preparing] .rts-dot{background:var(--dsw-alias-state-warn-primary);animation:rts-pulse 1.2s ease-in-out infinite;}
.rts-status[data-phase=error] .rts-dot{background:var(--dsw-alias-state-error-primary);}
@keyframes rts-pulse{0%,100%{opacity:.45;transform:scale(.85)}50%{opacity:1;transform:scale(1.1)}}
.rts-toolbar{display:flex;align-items:flex-end;gap:12px;flex-wrap:wrap;padding:16px;border:1px solid var(--dsw-alias-border-l1);border-radius:14px;background:var(--dsw-alias-bg-layer-1);margin-bottom:18px;}
.rts-field{display:flex;flex-direction:column;gap:6px;min-width:132px;}
.rts-label{font-size:11px;line-height:16px;font-weight:600;letter-spacing:.02em;color:var(--dsw-alias-label-secondary);}
.rts-select,.rts-input{height:34px;box-sizing:border-box;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;padding:0 10px;outline:none;}
.rts-select:focus-visible,.rts-input:focus-visible,.rts-button:focus-visible,.rts-iconbtn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px;}
.rts-select:disabled{opacity:.55;cursor:not-allowed;}
.rts-grow{flex:1;}
.rts-endpoint{display:flex;align-items:flex-end;gap:12px;flex-wrap:wrap;padding:16px;border:1px solid var(--dsw-alias-border-l1);border-radius:14px;background:var(--dsw-alias-bg-layer-1);margin-bottom:18px;}
.rts-endpoint .rts-field{flex:1 1 200px;}
.rts-endpoint .rts-note{flex:1 1 100%;font-size:10px;line-height:16px;color:var(--dsw-alias-label-tertiary);}
.rts-endpoint .rts-note[data-status=ok]{color:var(--dsw-alias-state-success-primary);}
.rts-button{height:36px;padding:0 17px;border-radius:8px;border:1px solid transparent;font:inherit;font-size:13px;font-weight:600;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:7px;white-space:nowrap;transition:background .15s ease,opacity .15s ease;}
.rts-button.primary{background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-inverted);}
.rts-button.primary:hover{background:var(--dsw-alias-button-primary-hover);}
.rts-button.danger{background:var(--dsw-alias-button-elevated-fill);color:var(--dsw-alias-state-error-primary);border-color:var(--dsw-alias-border-l2);}
.rts-button:disabled{opacity:.55;cursor:default;}
.rts-content{display:grid;grid-template-columns:minmax(0,1.9fr) minmax(250px,1fr);gap:16px;align-items:start;}
.rts-card{border:1px solid var(--dsw-alias-border-l1);border-radius:14px;background:var(--dsw-alias-bg-layer-1);overflow:hidden;}
.rts-card-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:13px 16px;border-bottom:1px solid var(--dsw-alias-border-l1);}
.rts-card-title{margin:0;font-size:13px;line-height:20px;font-weight:650;}
.rts-card-meta{font-size:11px;color:var(--dsw-alias-label-tertiary);}
.rts-stream{min-height:270px;max-height:calc(100vh - 360px);overflow:auto;padding:8px;}
.rts-live-now{display:flex;gap:11px;padding:12px;margin:2px 2px 8px;border-radius:10px;background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l1);}
.rts-wave{display:flex;align-items:center;gap:2px;flex:none;height:22px;width:24px;}
.rts-wave span{width:3px;border-radius:2px;background:var(--dsw-alias-brand-primary);height:6px;transition:height .12s ease;}
.rts-now-text{min-width:0;flex:1;font-size:14px;line-height:22px;}
.rts-now-label{font-size:10px;font-weight:650;letter-spacing:.08em;text-transform:uppercase;color:var(--dsw-alias-brand-primary);margin-bottom:2px;}
.rts-line{display:grid;grid-template-columns:52px minmax(0,1fr);gap:10px;padding:11px 10px;border-radius:9px;}
.rts-line:hover{background:var(--dsw-alias-interactive-bg-hover);}
.rts-time{font-size:10px;line-height:18px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums;padding-top:2px;}
.rts-translation{font-size:15px;line-height:23px;font-weight:550;word-break:break-word;}
.rts-source{margin-top:3px;font-size:11px;line-height:18px;color:var(--dsw-alias-label-tertiary);word-break:break-word;}
.rts-line[data-status=translating] .rts-translation{color:var(--dsw-alias-label-tertiary);font-weight:400;}
.rts-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;gap:11px;min-height:250px;padding:30px;color:var(--dsw-alias-label-secondary);}
.rts-empty-icon{width:46px;height:46px;border-radius:14px;display:flex;align-items:center;justify-content:center;background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-tertiary);}
.rts-empty p{margin:0;max-width:330px;font-size:12px;line-height:20px;}
.rts-side{display:flex;flex-direction:column;gap:16px;}
.rts-panel{padding:15px 16px 17px;}
.rts-panel h3{margin:0 0 12px;font-size:12px;line-height:18px;font-weight:650;color:var(--dsw-alias-label-secondary);}
.rts-switch-row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:4px 0 12px;}
.rts-switch-copy{min-width:0;}
.rts-switch-title{font-size:13px;line-height:19px;font-weight:550;}
.rts-switch-hint{margin-top:2px;font-size:10px;line-height:16px;color:var(--dsw-alias-label-tertiary);}
.rts-switch{position:relative;width:38px;height:22px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);cursor:pointer;flex:none;padding:0;transition:background .16s ease;}
.rts-switch::after{content:'';position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;background:var(--dsw-alias-label-secondary);transition:transform .16s ease,background .16s ease;}
.rts-switch[aria-checked=true]{background:var(--dsw-alias-brand-primary);border-color:transparent;}
.rts-switch[aria-checked=true]::after{transform:translateX(16px);background:#fff;}
.rts-range{width:100%;accent-color:var(--dsw-alias-brand-primary);}
.rts-seg{display:inline-flex;padding:2px;border-radius:8px;background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l1);gap:2px;}
.rts-seg button{border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;height:26px;padding:0 11px;cursor:pointer;}
.rts-seg button[aria-pressed=true]{background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);box-shadow:0 1px 3px rgba(0,0,0,.1);}
.rts-textarea{width:100%;min-height:120px;box-sizing:border-box;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;line-height:19px;padding:9px 10px;outline:none;resize:vertical;}
.rts-textarea:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px;}
.rts-glossary-meta{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:10px;}
.rts-glossary-status{font-size:10px;line-height:16px;color:var(--dsw-alias-label-tertiary);}
.rts-glossary-status[data-status=error]{color:var(--dsw-alias-state-error-primary);}
.rts-glossary-status[data-status=saved]{color:var(--dsw-alias-state-success-primary);}
.rts-glossary-errors{margin:10px 0 0;padding:0;list-style:none;display:flex;flex-direction:column;gap:4px;font-size:10px;line-height:16px;color:var(--dsw-alias-state-error-primary);}
.rts-glossary-errors li{display:flex;gap:6px;}
.rts-glossary-errors .line{flex:none;font-variant-numeric:tabular-nums;}
.rts-hints{padding:15px 16px;}
.rts-hints ol{margin:0;padding-left:17px;display:flex;flex-direction:column;gap:8px;font-size:11px;line-height:18px;color:var(--dsw-alias-label-secondary);}
.rts-hints li::marker{color:var(--dsw-alias-brand-primary);font-weight:650;}
.rts-note{margin:12px 0 0;padding-top:11px;border-top:1px solid var(--dsw-alias-border-l1);font-size:10px;line-height:17px;color:var(--dsw-alias-label-tertiary);}
.rts-prep{padding:15px 16px;margin-bottom:16px;border:1px solid var(--dsw-alias-border-l1);border-radius:14px;background:var(--dsw-alias-bg-layer-1);}
.rts-prep-top{display:flex;align-items:center;justify-content:space-between;gap:12px;font-size:12px;font-weight:600;}
.rts-bar{height:5px;border-radius:999px;background:var(--dsw-alias-bg-layer-3);overflow:hidden;margin:11px 0 9px;}
.rts-bar span{display:block;height:100%;border-radius:999px;background:var(--dsw-alias-brand-primary);transition:width .25s ease;}
.rts-bar.indeterminate span{width:36%;animation:rts-slide 1.4s ease-in-out infinite;}
@keyframes rts-slide{0%{transform:translateX(-100%)}100%{transform:translateX(310%)}}
.rts-prep-hint{font-size:10px;line-height:17px;color:var(--dsw-alias-label-tertiary);}
.rts-steps{display:flex;gap:6px;flex-wrap:wrap;margin-top:10px;}
.rts-step{font-size:9px;line-height:17px;padding:0 7px;border-radius:5px;border:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-tertiary);}
.rts-step[data-status=complete]{color:var(--dsw-alias-state-success-primary);border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary) 35%,transparent);}
.rts-step[data-status=running]{color:var(--dsw-alias-brand-primary);border-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 35%,transparent);}
.rts-error{display:flex;gap:10px;align-items:flex-start;padding:12px 14px;margin-bottom:16px;border-radius:10px;border:1px solid color-mix(in srgb,var(--dsw-alias-state-error-primary) 35%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 8%,transparent);font-size:11px;line-height:18px;color:var(--dsw-alias-state-error-primary);}
.rts-error b{font-weight:650;}
.rts-error p{margin:0;}
.rts-footer{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:18px;font-size:10px;line-height:16px;color:var(--dsw-alias-label-tertiary);}
.rts-footer .dot{width:3px;height:3px;border-radius:50%;background:currentColor;opacity:.5;}
.rts-devmeta{display:flex;gap:12px;flex-wrap:wrap;margin-top:10px;font-size:10px;color:var(--dsw-alias-label-tertiary);}
@media (max-width:820px){.rts-page{padding:20px 16px 40px}.rts-content{grid-template-columns:minmax(0,1fr)}.rts-stream{max-height:none}.rts-toolbar{align-items:stretch}.rts-field{flex:1 1 140px}.rts-toolbar .rts-grow{display:none}.rts-toolbar .rts-button{width:100%}.rts-endpoint .rts-button{width:100%}}
`

    function fallbackT(key) {
      const dictionaries = DICTIONARIES.zh
      return dictionaries[key] ?? key
    }

    function formatTime(value) {
      try {
        return new Date(value).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
      } catch {
        return ''
      }
    }

    function Icon({ size = 18 }) {
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          'aria-hidden': true,
          style: { display: 'block' },
        },
        h('path', {
          d: 'M5.6 3.5h12.8a3.1 3.1 0 0 1 3.1 3.1v8.2a3.1 3.1 0 0 1-3.1 3.1h-6.1L7.6 21v-3.1H5.6a3.1 3.1 0 0 1-3.1-3.1V6.6a3.1 3.1 0 0 1 3.1-3.1Z',
          fill: 'currentColor',
        }),
        h('path', {
          d: 'M6.4 8.1h11.2M6.4 11.2h7.4M6.4 14.3h9.2',
          stroke: 'var(--dsw-alias-bg-base, #0b1020)',
          strokeWidth: 1.55,
          strokeLinecap: 'round',
        }),
      )
    }

    function IconWave() {
      return h(
        'svg',
        {
          width: 46,
          height: 46,
          viewBox: '0 0 24 24',
          fill: 'none',
          'aria-hidden': true,
        },
        h('path', {
          d: 'M4 10v4m4-7v10m4-13v16m4-11v6m4-3v0',
          stroke: 'currentColor',
          strokeWidth: 1.7,
          strokeLinecap: 'round',
        }),
      )
    }

    function Meter({ level }) {
      return h(
        'div',
        { className: 'rts-wave', 'aria-hidden': true },
        [0, 1, 2, 3, 4].map((index) =>
          h('span', {
            key: index,
            style: {
              height: `${5 + Math.round(Math.min(1, Math.max(0, level)) * 17 * (0.55 + 0.45 * Math.sin((index + 1) * 1.7)))}px`,
            },
          }),
        ),
      )
    }

    function StatusPill({ phase, t }) {
      const key =
        phase === 'listening'
          ? 'status.listening'
          : phase === 'preparing'
            ? 'status.preparing'
            : phase === 'error'
              ? 'status.error'
              : 'status.idle'
      return h(
        'span',
        { className: 'rts-status', 'data-phase': phase, role: 'status' },
        h('span', { className: 'rts-dot' }),
        t(key),
      )
    }

    function Preparation({ state, t }) {
      const prep = state.preparation
      const phase = prep?.phase || 'checking'
      const total = Number(prep?.totalBytes)
      const done = Number(prep?.completedBytes)
      const hasPercent = Number.isFinite(total) && total > 0 && Number.isFinite(done)
      const percent = hasPercent ? Math.max(0, Math.min(100, Math.round((done / total) * 100))) : 0
      const label =
        phase === 'downloading'
          ? t('prep.downloading')
          : phase === 'verifying'
            ? t('prep.verifying')
            : phase === 'loading'
              ? t('prep.loading')
              : t('prep.checking')
      const steps = Array.isArray(prep?.steps) ? prep.steps : []
      return h(
        'section',
        { className: 'rts-prep', 'aria-live': 'polite' },
        h(
          'div',
          { className: 'rts-prep-top' },
          h('span', null, `${t('prep.title')} · ${label}`),
          hasPercent ? h('span', { className: 'rts-card-meta' }, `${percent}%`) : null,
        ),
        h(
          'div',
          { className: `rts-bar${hasPercent ? '' : ' indeterminate'}`, role: 'progressbar', 'aria-valuenow': hasPercent ? percent : undefined, 'aria-valuemin': 0, 'aria-valuemax': 100 },
          h('span', { style: hasPercent ? { width: `${percent}%` } : undefined }),
        ),
        h('div', { className: 'rts-prep-hint' }, t('prep.firstUse')),
        steps.length
          ? h(
              'div',
              { className: 'rts-steps' },
              steps.map((step) =>
                h(
                  'span',
                  { key: step.kind, className: 'rts-step', 'data-status': step.status },
                  t(`prep.step.${step.kind}`) || step.kind,
                ),
              ),
            )
          : null,
      )
    }

    function LiveStream({ state, t, onClear }) {
      const segments = Array.isArray(state.segments) ? state.segments.slice().reverse() : []
      const pending = state.pending
      return h(
        'section',
        { className: 'rts-card', 'aria-label': t('live.title') },
        h(
          'div',
          { className: 'rts-card-head' },
          h('h2', { className: 'rts-card-title' }, t('live.title')),
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 10 } },
            h('span', { className: 'rts-card-meta' }, `${segments.length}`),
            segments.length
              ? h('button', { type: 'button', className: 'rts-card-meta', onClick: onClear, style: { border: 0, background: 'transparent', cursor: 'pointer', color: 'inherit' } }, t('live.clear'))
              : null,
          ),
        ),
        h(
          'div',
          { className: 'rts-stream', 'aria-live': 'polite' },
          pending && pending.source
            ? h(
                'div',
                { className: 'rts-live-now' },
                h(Meter, { level: state.level || 0 }),
                h(
                  'div',
                  { className: 'rts-now-text' },
                  h('div', { className: 'rts-now-label' }, pending.translation ? t('live.liveTranslation') : t('live.pending')),
                  h('div', null, pending.translation || pending.source),
                  pending.translation ? h('div', { className: 'rts-source' }, pending.source) : null,
                ),
              )
            : null,
          segments.length === 0
            ? h(
                'div',
                { className: 'rts-empty' },
                h('span', { className: 'rts-empty-icon' }, h(IconWave)),
                h('p', null, state.running ? t('live.listening') : t('live.empty')),
              )
            : segments.map((segment) =>
                h(
                  'article',
                  { key: segment.id, className: 'rts-line', 'data-status': segment.status },
                  h('time', { className: 'rts-time' }, formatTime(segment.at)),
                  h(
                    'div',
                    null,
                    h('div', { className: 'rts-translation' }, segment.translation || segment.source),
                    h(
                      'div',
                      { className: 'rts-source' },
                      segment.status === 'translating' ? `${t('live.translating')} · ` : '',
                      segment.source,
                    ),
                  ),
                ),
              ),
        ),
      )
    }

    function GlossaryEditor({ t }) {
      const [text, setText] = useState('')
      const [count, setCount] = useState(0)
      const [errors, setErrors] = useState([])
      const [status, setStatus] = useState('idle')
      const [message, setMessage] = useState('')

      useEffect(() => {
        let active = true
        fetch(`${ROUTE}/glossary`, { cache: 'no-store' })
          .then((response) => (response.ok ? response.json() : Promise.reject(new Error(`HTTP ${response.status}`))))
          .then((value) => {
            if (!active) return
            setText(String(value?.text ?? ''))
            setCount(Array.isArray(value?.terms) ? value.terms.length : 0)
            setErrors([])
            setStatus('idle')
          })
          .catch(() => {
            if (!active) return
            setStatus('error')
            setMessage(t('glossary.loadFailed'))
          })
        return () => {
          active = false
        }
      }, [])

      const save = useCallback(async () => {
        setStatus('saving')
        setMessage('')
        setErrors([])
        try {
          const response = await fetch(`${ROUTE}/glossary`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text }),
          })
          const value = await response.json().catch(() => ({}))
          if (!response.ok) {
            setErrors(Array.isArray(value?.errors) ? value.errors : [])
            setStatus('error')
            setMessage(value?.error || t('glossary.saveFailed'))
            return
          }
          setCount(Array.isArray(value?.terms) ? value.terms.length : 0)
          setStatus('saved')
          setMessage(t('glossary.saved'))
        } catch {
          setStatus('error')
          setMessage(t('glossary.saveFailed'))
        }
      }, [text, t])

      const statusText =
        status === 'saving'
          ? t('glossary.saving')
          : status === 'saved'
            ? t('glossary.saved')
            : status === 'error'
              ? message || t('glossary.saveFailed')
              : `${t('glossary.count')} · ${count}`

      return h(
        'section',
        { className: 'rts-card rts-panel' },
        h('h3', null, t('glossary.title')),
        h('p', { className: 'rts-switch-hint', style: { margin: '0 0 9px' } }, t('glossary.hint')),
        h('textarea', {
          className: 'rts-textarea',
          value: text,
          spellCheck: false,
          placeholder: t('glossary.placeholder'),
          'aria-label': t('glossary.title'),
          onChange: (event) => {
            setText(event.target.value)
            setStatus('idle')
            setMessage('')
          },
        }),
        h(
          'div',
          { className: 'rts-glossary-meta' },
          h('span', { className: 'rts-glossary-status', 'data-status': status }, statusText),
          h(
            'button',
            {
              type: 'button',
              className: 'rts-button',
              disabled: status === 'saving',
              onClick: save,
            },
            t('glossary.save'),
          ),
        ),
        errors.length
          ? h(
              'ul',
              { className: 'rts-glossary-errors' },
              errors.map((item, index) => {
                const key = `glossary.error.${item?.code ?? 'missing-separator'}`
                const localized = t(key)
                return h(
                  'li',
                  { key: `${item?.code ?? 'error'}-${item?.line ?? index}` },
                  h('span', { className: 'line' }, `${t('glossary.line')} ${item?.line ?? '?'}${t('glossary.lineEnd')}`),
                  h('span', null, localized && localized !== key ? localized : item?.message || key),
                )
              }),
            )
          : null,
      )
    }

    function InstructionEditor({ t }) {
      const [text, setText] = useState('')
      const [custom, setCustom] = useState(false)
      const [status, setStatus] = useState('idle')
      const [message, setMessage] = useState('')

      useEffect(() => {
        let active = true
        fetch(`${ROUTE}/instruction`, { cache: 'no-store' })
          .then((response) => {
            // The route only exists once the plugin host has loaded this version;
            // the panel can be newer than the host after an update.
            if (response.status === 404) throw new Error('stale-host')
            return response.ok ? response.json() : Promise.reject(new Error(`HTTP ${response.status}`))
          })
          .then((value) => {
            if (!active) return
            setText(String(value?.text ?? ''))
            setCustom(Boolean(value?.custom))
            setStatus('idle')
            setMessage('')
          })
          .catch((error) => {
            if (!active) return
            setStatus('error')
            setMessage(error.message === 'stale-host' ? t('instruction.staleHost') : t('instruction.loadFailed'))
          })
        return () => {
          active = false
        }
      }, [])

      const save = useCallback(
        async (next) => {
          setStatus('saving')
          setMessage('')
          try {
            const response = await fetch(`${ROUTE}/instruction`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ text: next }),
            })
            const value = await response.json().catch(() => ({}))
            if (!response.ok) {
              setStatus('error')
              setMessage(value?.error || t('instruction.saveFailed'))
              return
            }
            setText(String(value?.text ?? ''))
            setCustom(Boolean(value?.custom))
            setStatus('saved')
            setMessage(value?.custom ? t('instruction.saved') : t('instruction.resetDone'))
          } catch {
            setStatus('error')
            setMessage(t('instruction.saveFailed'))
          }
        },
        [t],
      )

      const statusText =
        status === 'saving'
          ? t('instruction.saving')
          : status === 'saved' || status === 'error'
            ? message
            : custom
              ? t('instruction.custom')
              : t('instruction.default')

      return h(
        'section',
        { className: 'rts-card rts-panel' },
        h('h3', null, t('instruction.title')),
        h('p', { className: 'rts-switch-hint', style: { margin: '0 0 9px' } }, t('instruction.hint')),
        h('textarea', {
          className: 'rts-textarea',
          style: { minHeight: 180 },
          spellCheck: false,
          'aria-label': t('instruction.title'),
          value: text,
          onChange: (event) => {
            setText(event.target.value)
            setStatus('idle')
            setMessage('')
          },
        }),
        h(
          'div',
          { className: 'rts-glossary-meta' },
          h('span', { className: 'rts-glossary-status', 'data-status': status }, statusText),
          h(
            'div',
            { style: { display: 'flex', gap: 8 } },
            h('button', { type: 'button', className: 'rts-button', disabled: status === 'saving', onClick: () => save(text) }, t('instruction.save')),
            h(
              'button',
              { type: 'button', className: 'rts-button', disabled: status === 'saving' || !custom, onClick: () => save('') },
              t('instruction.reset'),
            ),
          ),
        ),
      )
    }

    function SidePanel({ state, t, disabled, onChangeOverlay }) {
      const overlay = state.overlayVisible
      return h(
        'aside',
        { className: 'rts-side' },
        h(
          'section',
          { className: 'rts-card rts-panel' },
          h('h3', null, t('field.overlay')),
          h(
            'div',
            { className: 'rts-switch-row' },
            h(
              'div',
              { className: 'rts-switch-copy' },
              h('div', { className: 'rts-switch-title' }, overlay ? t('overlay.on') : t('overlay.off')),
              h('div', { className: 'rts-switch-hint' }, t('field.overlayHint')),
            ),
            h('button', {
              type: 'button',
              className: 'rts-switch',
              role: 'switch',
              'aria-checked': overlay,
              'aria-label': t('field.overlay'),
              disabled,
              onClick: () => onChangeOverlay({ visible: !overlay }),
            }),
          ),
          h(
            'label',
            { className: 'rts-field', style: { marginBottom: 12 } },
            h('span', { className: 'rts-label' }, `${t('field.fontSize')} · ${state.fontSize}`),
            h('input', {
              className: 'rts-range',
              type: 'range',
              min: 18,
              max: 48,
              step: 1,
              value: state.fontSize,
              disabled,
              'aria-label': t('field.fontSize'),
              onChange: (event) => onChangeOverlay({ fontSize: Number(event.target.value) }),
            }),
          ),
          h(
            'div',
            { className: 'rts-field' },
            h('span', { className: 'rts-label' }, t('field.position')),
            h(
              'div',
              { className: 'rts-seg' },
              ['bottom', 'top'].map((position) =>
                h(
                  'button',
                  {
                    key: position,
                    type: 'button',
                    'aria-pressed': state.position === position,
                    disabled,
                    onClick: () => onChangeOverlay({ position }),
                  },
                  t(`position.${position}`),
                ),
              ),
            ),
          ),
        ),
        h(GlossaryEditor, { t }),
        // Only a model reads the instruction, so the editor is shown only while
        // the chain reaches one.
        [...(state.translationChain ?? []), ...(state.draftTranslationChain ?? [])].includes('llm') ? h(InstructionEditor, { t }) : null,
        h(
          'section',
          { className: 'rts-card rts-hints' },
          h('h3', null, t('hint.title')),
          h(
            'ol',
            null,
            h('li', null, t('hint.step1')),
            h('li', null, t('hint.step2')),
            h('li', null, t('hint.step3')),
          ),
          h('p', { className: 'rts-note' }, t('hint.note')),
        ),
      )
    }

    // The presets the panel offers, in menu order. A custom chain from the
    // plugin config is shown as one extra entry and cannot be edited here.
    const ENGINE_PRESETS = ['auto', 'bing', 'google', 'llm', 'llm-bing', 'bing-llm']

    function Page(props) {
      const t = props.t || fallbackT
      const [state, setState] = useState(null)
      const [busy, setBusy] = useState(false)
      const [connectionError, setConnectionError] = useState(null)
      const [localError, setLocalError] = useState(null)
      const [llmOptions, setLlmOptions] = useState(null)
      const [llmError, setLlmError] = useState(null)
      // The endpoint form is typed into, so it is kept apart from the stored
      // endpoint that arrives with every state frame.
      const [endpointForm, setEndpointForm] = useState({ baseUrl: '', model: '', apiKey: '' })
      const [endpointNote, setEndpointNote] = useState(null)
      const [endpointBusy, setEndpointBusy] = useState(false)
      // "Custom endpoint" picked before anything is stored: the form comes
      // first, and the host is told only once it can be saved.
      const [sourceDraft, setSourceDraft] = useState(null)

      useEffect(() => {
        let active = true
        let events = null
        let retryTimer = null
        const apply = (next) => {
          if (!active) return
          setState(next)
          setConnectionError(null)
        }
        fetch(`${ROUTE}/state`, { cache: 'no-store' })
          .then((response) => (response.ok ? response.json() : Promise.reject(new Error(`HTTP ${response.status}`))))
          .then(apply)
          .catch((error) => active && setConnectionError(error.message))
        const connect = () => {
          if (!active) return
          events = new EventSource(`${ROUTE}/events`)
          events.onopen = () => {
            if (active) setConnectionError(null)
          }
          events.onmessage = (event) => {
            try {
              const message = JSON.parse(event.data)
              if (message.type === 'state') apply(message.state)
              else if (message.type === 'level') {
                setState((current) => (current ? { ...current, level: message.level } : current))
              }
            } catch {
              // ignore malformed frame
            }
          }
          events.onerror = () => {
            if (!active) return
            setConnectionError('EventSource')
            try {
              events.close()
            } catch {
              // ignore
            }
            retryTimer = setTimeout(connect, 2000)
          }
        }
        connect()
        return () => {
          active = false
          if (retryTimer) clearTimeout(retryTimer)
          try {
            events?.close()
          } catch {
            // ignore
          }
        }
      }, [])

      const post = useCallback(async (path, body) => {
        const response = await fetch(`${ROUTE}${path}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body ?? {}),
        })
        const value = await response.json().catch(() => ({}))
        if (!response.ok) throw new Error(value.error || `HTTP ${response.status}`)
        if (value && value.segments) setState(value)
        return value
      }, [])

      // The models the Harness offers rarely change while the panel is open, so
      // one read on mount is enough; a failed read gets a manual retry.
      const loadLlmOptions = useCallback(async () => {
        try {
          const response = await fetch(`${ROUTE}/llm-options`, { cache: 'no-store' })
          // The route only exists once the plugin host has loaded this version;
          // the panel can be newer than the host after an update.
          if (response.status === 404) throw new Error('stale-host')
          if (!response.ok) throw new Error(`HTTP ${response.status}`)
          setLlmOptions(await response.json())
          setLlmError(null)
        } catch (error) {
          setLlmError(error.message)
        }
      }, [])

      useEffect(() => {
        loadLlmOptions()
      }, [loadLlmOptions])

      // The stored endpoint fills the form when it arrives and after each save.
      // The key is never sent back, so that field always starts empty.
      const storedBaseUrl = state?.llmEndpoint?.baseUrl
      const storedModel = state?.llmEndpoint?.model
      useEffect(() => {
        if (storedBaseUrl && storedModel) setEndpointForm({ baseUrl: storedBaseUrl, model: storedModel, apiKey: '' })
      }, [storedBaseUrl, storedModel])

      const onStart = useCallback(async () => {
        if (busy) return
        setBusy(true)
        setLocalError(null)
        try {
          await post('/start', {
            sourceLanguage: state?.sourceLanguage || 'en',
            overlayVisible: state?.overlayVisible !== false,
            fontSize: state?.fontSize || 30,
            position: state?.position || 'bottom',
          })
        } catch (error) {
          setLocalError(error.message)
        } finally {
          setBusy(false)
        }
      }, [busy, post, state])

      const onStop = useCallback(async () => {
        if (busy) return
        setBusy(true)
        setLocalError(null)
        try {
          await post('/stop')
        } catch (error) {
          setLocalError(error.message)
        } finally {
          setBusy(false)
        }
      }, [busy, post])

      const onChangeOverlay = useCallback(
        async (patch) => {
          setLocalError(null)
          if (state) setState({ ...state, ...patch })
          try {
            await post('/overlay', patch)
          } catch (error) {
            setLocalError(error.message)
          }
        },
        [post, state],
      )

      const onSourceChange = useCallback((event) => {
        const value = event.target.value
        setState((current) => (current ? { ...current, sourceLanguage: value } : current))
      }, [])

      // The engine applies to the next line, so it stays enabled while listening.
      const onEngineChange = useCallback(
        async (event) => {
          const value = event.target.value
          setLocalError(null)
          setState((current) => (current ? { ...current, translationEngine: value } : current))
          try {
            await post('/translation-engine', { engine: value })
          } catch (error) {
            setLocalError(error.message)
          }
        },
        [post],
      )

      // The model applies to the next line, so it stays enabled while listening.
      const onLlmChange = useCallback(
        async (event) => {
          const value = event.target.value
          setLocalError(null)
          try {
            if (!value) {
              await post('/llm-config', { follow: true })
              return
            }
            const [provider, model] = value.split('\u0000')
            await post('/llm-config', { provider, model })
          } catch (error) {
            setLocalError(error.message)
            // A refused choice leaves the stored one in place; the list that
            // offered it may be stale, so read it again.
            loadLlmOptions()
          }
        },
        [loadLlmOptions, post],
      )

      const onLlmSourceChange = useCallback(
        async (event) => {
          const value = event.target.value
          setLocalError(null)
          setEndpointNote(null)
          if (value === 'custom' && !state?.llmEndpoint) {
            // Nothing is stored yet, so there is nothing to switch to: the
            // form has to be filled in and saved first.
            setSourceDraft('custom')
            return
          }
          setSourceDraft(null)
          try {
            await post('/llm-config', { source: value })
          } catch (error) {
            setLocalError(error.message)
          }
        },
        [post, state],
      )

      const onSaveEndpoint = useCallback(
        async (test) => {
          if (endpointBusy) return
          setEndpointBusy(true)
          setLocalError(null)
          setEndpointNote(null)
          try {
            await post('/llm-endpoint', { baseUrl: endpointForm.baseUrl, model: endpointForm.model, apiKey: endpointForm.apiKey, test })
            setSourceDraft(null)
            setEndpointForm((current) => ({ ...current, apiKey: '' }))
            setEndpointNote(test ? t('endpoint.tested') : t('endpoint.saved'))
          } catch (error) {
            setLocalError(error.message)
          } finally {
            setEndpointBusy(false)
          }
        },
        [endpointBusy, endpointForm, post, t],
      )

      const onClearEndpointKey = useCallback(async () => {
        if (endpointBusy || !state?.llmEndpoint) return
        setEndpointBusy(true)
        setLocalError(null)
        setEndpointNote(null)
        try {
          // The stored address and model, not the form: clearing a key must
          // not also save half-typed edits.
          await post('/llm-endpoint', { baseUrl: state.llmEndpoint.baseUrl, model: state.llmEndpoint.model, clearKey: true })
          setEndpointForm((current) => ({ ...current, apiKey: '' }))
          setEndpointNote(t('endpoint.keyCleared'))
        } catch (error) {
          setLocalError(error.message)
        } finally {
          setEndpointBusy(false)
        }
      }, [endpointBusy, post, state, t])

      const phase = state?.phase || (connectionError ? 'error' : 'idle')
      const error = localError || state?.error || (!state && connectionError ? `无法连接到字幕服务（${connectionError}）` : null)
      const canStart = !busy && !state?.running && phase !== 'preparing'
      const isPreparing = phase === 'preparing'
      const isListening = state?.running || phase === 'listening'
      const engineId = state?.translationEngine || 'auto'
      // The model only matters to a chain that reaches it.
      const usesLlm = [...(state?.translationChain ?? []), ...(state?.draftTranslationChain ?? [])].includes('llm')
      const llmValue = state?.llmProvider && state?.llmModel ? `${state.llmProvider}\u0000${state.llmModel}` : ''
      const sessionModel = llmOptions?.default?.model ? `${llmOptions.default.provider} / ${llmOptions.default.model}` : ''
      const defaultLabel = sessionModel ? t('llm.defaultOption').replace('{model}', sessionModel) : t('llm.follow')
      const llmGroups = (llmOptions?.providers ?? []).map((provider) => ({
        key: provider.id,
        // A provider whose models cannot be listed stays visible with the
        // reason: dropping it would look like a missing provider.
        label: provider.error ? `${provider.name} — ${provider.error}` : provider.name,
        models: provider.models.map((model) => ({
          value: `${provider.id}\u0000${model.id}`,
          label: model.name === model.id ? model.id : t('llm.modelOption').replace('{name}', model.name).replace('{id}', model.id),
        })),
      }))
      const llmHasModels = llmGroups.some((group) => group.models.length > 0)
      // A pin made before the catalog was read, or one whose provider vanished,
      // still has to show as the current choice.
      const llmUnlisted = llmValue !== '' && !llmGroups.some((group) => group.models.some((model) => model.value === llmValue))
      const llmSource = sourceDraft ?? state?.llmSource ?? 'harness'
      const storedEndpoint = state?.llmEndpoint ?? null
      const secondaryButton = { height: 34, padding: '0 12px', borderColor: 'var(--dsw-alias-border-l2)' }

      // The Harness model list is hidden while a custom endpoint is in use.
      const harnessModelFields =
        llmSource === 'harness'
          ? [
              h(
                'label',
                { key: 'model', className: 'rts-field' },
                h('span', { className: 'rts-label' }, t('field.llm')),
                h(
                  'select',
                  {
                    className: 'rts-select',
                    style: { maxWidth: 280 },
                    value: llmValue,
                    title: llmValue ? llmValue.replace('\u0000', ' / ') : defaultLabel,
                    disabled: busy || !usesLlm || !llmOptions?.available,
                    onChange: onLlmChange,
                  },
                  llmOptions?.available
                    ? [
                        h('option', { key: '', value: '' }, defaultLabel),
                        llmGroups.map((group) =>
                          h(
                            'optgroup',
                            { key: group.key, label: group.label },
                            group.models.map((model) => h('option', { key: model.value, value: model.value }, model.label)),
                          ),
                        ),
                        llmUnlisted ? h('option', { key: llmValue, value: llmValue }, llmValue.replace('\u0000', ' / ')) : null,
                        llmGroups.length === 0 && !llmHasModels
                          ? h('option', { key: '__none__', value: '__none__', disabled: true }, t('llm.none'))
                          : null,
                      ]
                    : h('option', { value: '' }, llmError === 'stale-host' ? t('llm.staleHost') : llmError ? t('llm.unavailable') : '…'),
                ),
              ),
              llmError
                ? h(
                    'button',
                    { key: 'retry', type: 'button', className: 'rts-button', style: secondaryButton, onClick: loadLlmOptions },
                    t('action.retry'),
                  )
                : null,
            ]
          : null

      const endpointFields =
        llmSource === 'custom'
          ? h(
              'div',
              { className: 'rts-endpoint' },
              h(
                'label',
                { className: 'rts-field' },
                h('span', { className: 'rts-label' }, t('endpoint.baseUrl')),
                h('input', {
                  className: 'rts-input',
                  type: 'text',
                  spellCheck: false,
                  placeholder: 'https://api.example.com/v1',
                  value: endpointForm.baseUrl,
                  onChange: (event) => setEndpointForm((current) => ({ ...current, baseUrl: event.target.value })),
                }),
              ),
              h(
                'label',
                { className: 'rts-field' },
                h('span', { className: 'rts-label' }, t('endpoint.model')),
                h('input', {
                  className: 'rts-input',
                  type: 'text',
                  spellCheck: false,
                  placeholder: 'deepseek-chat',
                  value: endpointForm.model,
                  onChange: (event) => setEndpointForm((current) => ({ ...current, model: event.target.value })),
                }),
              ),
              h(
                'label',
                { className: 'rts-field' },
                h('span', { className: 'rts-label' }, t('endpoint.key')),
                h('input', {
                  className: 'rts-input',
                  type: 'password',
                  autoComplete: 'off',
                  placeholder: storedEndpoint?.hasKey ? t('endpoint.keyStored') : t('endpoint.keyOptional'),
                  value: endpointForm.apiKey,
                  onChange: (event) => setEndpointForm((current) => ({ ...current, apiKey: event.target.value })),
                }),
              ),
              h('button', { type: 'button', className: 'rts-button primary', disabled: endpointBusy, onClick: () => onSaveEndpoint(true) }, t('endpoint.testSave')),
              h('button', { type: 'button', className: 'rts-button', style: secondaryButton, disabled: endpointBusy, onClick: () => onSaveEndpoint(false) }, t('endpoint.save')),
              storedEndpoint?.hasKey
                ? h('button', { type: 'button', className: 'rts-button', style: secondaryButton, disabled: endpointBusy, onClick: onClearEndpointKey }, t('endpoint.clearKey'))
                : null,
              h(
                'span',
                { className: 'rts-note', 'data-status': endpointNote ? 'ok' : undefined },
                endpointBusy ? t('endpoint.testing') : endpointNote || t('endpoint.hint'),
              ),
            )
          : null

      if (!state && connectionError) {
        return h(
          'div',
          { className: 'rts-page' },
          h('style', null, CSS),
          h(
            'div',
            { className: 'rts-shell' },
            h(
              'div',
              { className: 'rts-error' },
              h('div', null, h('b', null, t('error.title')), h('p', null, error)),
            ),
            h('button', { type: 'button', className: 'rts-button primary', onClick: () => location.reload() }, t('action.retry')),
          ),
        )
      }

      return h(
        'div',
        { className: 'rts-page' },
        h('style', null, CSS),
        h(
          'div',
          { className: 'rts-shell' },
          h(
            'header',
            { className: 'rts-header' },
            h('span', { className: 'rts-mark' }, h(Icon, { size: 24 })),
            h(
              'div',
              { className: 'rts-heading' },
              h('h1', { className: 'rts-title' }, t('page.title'), h('span', { className: 'rts-badge' }, t('empty.badge'))),
              h('p', { className: 'rts-subtitle' }, t('page.subtitle')),
            ),
            h(StatusPill, { phase, t }),
          ),
          h(
            'div',
            { className: 'rts-toolbar' },
            h(
              'label',
              { className: 'rts-field' },
              h('span', { className: 'rts-label' }, t('field.source')),
              h(
                'select',
                {
                  className: 'rts-select',
                  value: state?.sourceLanguage || 'en',
                  disabled: busy || isPreparing || isListening,
                  onChange: onSourceChange,
                },
                h('option', { value: 'ja' }, t('source.ja')),
                h('option', { value: 'en' }, t('source.en')),
              ),
            ),
            h(
              'label',
              { className: 'rts-field' },
              h('span', { className: 'rts-label' }, t('field.target')),
              h(
                'select',
                { className: 'rts-select', value: 'zh-CN', disabled: true },
                h('option', { value: 'zh-CN' }, t('target.zh')),
              ),
            ),
            h(
              'label',
              { className: 'rts-field' },
              h('span', { className: 'rts-label' }, t('field.engine')),
              h(
                'select',
                {
                  className: 'rts-select',
                  value: engineId,
                  disabled: busy,
                  onChange: onEngineChange,
                },
                ENGINE_PRESETS.map((id) => h('option', { key: id, value: id }, t(`engine.${id}`))),
                engineId === 'custom' ? h('option', { value: 'custom' }, t('engine.custom')) : null,
              ),
            ),
            h(
              'label',
              { className: 'rts-field' },
              h('span', { className: 'rts-label' }, t('field.llmSource')),
              h(
                'select',
                {
                  className: 'rts-select',
                  value: llmSource,
                  disabled: busy,
                  onChange: onLlmSourceChange,
                },
                h('option', { value: 'harness' }, t('llmSource.harness')),
                h('option', { value: 'custom' }, t('llmSource.custom')),
              ),
            ),
            harnessModelFields,
            h('span', { className: 'rts-grow' }),
            isListening
              ? h('button', { type: 'button', className: 'rts-button danger', onClick: onStop, disabled: busy }, t('action.stop'))
              : h('button', { type: 'button', className: 'rts-button primary', onClick: onStart, disabled: !canStart }, isPreparing ? t('status.preparing') : t('action.start')),
          ),
          endpointFields,
          error
            ? h(
                'div',
                { className: 'rts-error', role: 'alert' },
                h(
                  'div',
                  null,
                  h('b', null, t('error.title')),
                  h('p', null, error),
                ),
              )
            : null,
          isPreparing ? h(Preparation, { state, t }) : null,
          h(
            'div',
            { className: 'rts-content' },
            h(LiveStream, {
              state: state || { segments: [], pending: null, running: false },
              t,
              onClear: () => {
                setState((current) => (current ? { ...current, segments: [], pending: null } : current))
                post('/clear').catch((error) => setLocalError(error.message))
              },
            }),
            h(SidePanel, { state: state || { overlayVisible: true, fontSize: 30, position: 'bottom' }, t, disabled: busy, onChangeOverlay }),
          ),
          h(
            'footer',
            { className: 'rts-footer' },
            h('span', null, t('footer.note')),
            state?.device ? h('span', { className: 'dot' }) : null,
            state?.device ? h('span', null, `${t('device.system')}: ${state.device}`) : null,
            state?.vad ? h('span', { className: 'dot' }) : null,
            state?.vad ? h('span', null, `${t('device.vad')}: ${state.vad}`) : null,
          ),
        ),
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, DICTIONARIES), 'realtime-subtitles: locale')
        const t = ctx.locale.bind(NS)
        ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register(
            {
              name: 'sidebar.panellist',
              id: 'realtime-subtitles',
              order: 12,
              locale: NS,
              label: () => t('panel.label'),
            },
            Icon,
          ),
        )
        ctx.slots.inject('main', () =>
          ctx.slots.register(
            {
              name: 'main',
              key: 'realtime-subtitles',
              locale: NS,
              inject: () => ({ t }),
            },
            Page,
          ),
        )
      },
    }
  },
})
