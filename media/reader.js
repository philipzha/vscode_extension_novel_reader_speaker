(function () {
  const vscode = acquireVsCodeApi();

  const scroller = document.getElementById("scroller");
  const statusEl = document.getElementById("status");
  const contentRoot = document.getElementById("contentRoot");

  const zoomOutBtn = document.getElementById("zoomOut");
  const zoomInBtn = document.getElementById("zoomIn");
  const zoomLabel = document.getElementById("zoomLabel");
  const themeSelect = document.getElementById("themeSelect");

  const prevChapterBtn = document.getElementById("prevChapter");
  const nextChapterBtn = document.getElementById("nextChapter");
  const tocBtn = document.getElementById("tocBtn");
  const tocPanel = document.getElementById("tocPanel");
  const tocClose = document.getElementById("tocClose");
  const tocList = document.getElementById("tocList");

  const ttsPlayPauseBtn = document.getElementById("ttsPlayPause");
  const ttsRateSelect = document.getElementById("ttsRate");
  const ttsVoiceSelect = document.getElementById("ttsVoice");
  const ttsAutoScrollInput = document.getElementById("ttsAutoScroll");
  const ttsStateLabel = document.getElementById("ttsStateLabel");

  // --- EDGE-TTS HIJACK START (真实后端模式) ---
  // 通过 postMessage 将文本发送到 VS Code 后端，后端调用 edge-tts 生成 MP3
  // 音频以 base64 返回，前端解码后用 Web Audio API 播放
  const edgeAudioCtx = new (window.AudioContext || window.webkitAudioContext)();
  let edgeSpeaking = false;
  let edgePaused = false;
  let edgeUtterance = null;   // 当前待处理的 utterance
  let edgeAudioSrc = null;    // AudioBufferSourceNode
  let edgeAudioGain = null;
  let edgeTtsSegmentText = "";
  let edgeAudioGen = 0;       // 每次 speak/cancel 递增，防 decodeAudioData 异步回调过期

  console.log("[SAPI5] Hijack loaded (OFFLINE SAPI5 MODE)");

  const edgeTtsMock = {
    get speaking() { return edgeSpeaking; },
    get paused() { return edgePaused; },
    speak: function(utterance) {
      var txt = utterance.text || "";
      console.log("[SAPI5] speak() len:", txt.length, "rate:", utterance.rate);
      edgeAudioGen++;
      edgeSpeaking = true;
      edgePaused = false;
      edgeUtterance = utterance;
      edgeTtsSegmentText = txt;
      if (utterance.onstart) utterance.onstart({ type: 'start' });
      // 发送到后端生成音频
      vscode.postMessage({
        type: "edgeTTS:speak",
        text: txt,
        voice: (utterance.voice && utterance.voice.voiceURI) || progress.ttsVoiceUri || "zh-CN-XiaoxiaoNeural",
        rate: utterance.rate || progress.ttsRate || 1
      });
    },
    cancel: function() {
      console.log("[SAPI5] cancel()");
      edgeAudioGen++;
      edgeSpeaking = false;
      edgePaused = false;
      edgeUtterance = null;
      if (edgeAudioSrc) { try { edgeAudioSrc.stop(); } catch(_) {} edgeAudioSrc = null; }
      vscode.postMessage({ type: "edgeTTS:cancel" });
    },
    pause: function() {
      console.log("[SAPI5] pause()");
      edgePaused = true;
      if (edgeAudioCtx.state === 'running') edgeAudioCtx.suspend();
    },
    resume: function() {
      console.log("[SAPI5] resume()");
      edgePaused = false;
      if (edgeAudioCtx.state === 'suspended') edgeAudioCtx.resume();
    },
    getVoices: function() {
      return [
        { name: "zh-CN-XiaoxiaoNeural", lang: "zh-CN", default: true, localService: true, voiceURI: "zh-CN-XiaoxiaoNeural" },
        { name: "zh-CN-YunxiNeural", lang: "zh-CN", default: false, localService: true, voiceURI: "zh-CN-YunxiNeural" },
        { name: "zh-CN-Huihui", lang: "zh-CN", default: false, localService: true, voiceURI: "zh-CN-Huihui" },
        { name: "zh-CN-Yaoyao", lang: "zh-CN", default: false, localService: true, voiceURI: "zh-CN-Yaoyao" },
        { name: "zh-CN-Kangkang", lang: "zh-CN", default: false, localService: true, voiceURI: "zh-CN-Kangkang" }
      ];
    }
  };
  try {
    Object.defineProperty(window, 'speechSynthesis', {
      get: function() { return edgeTtsMock; },
      set: function(v) {},
      configurable: true, enumerable: true
    });
    console.log("[SAPI5] defineProperty succeeded");
  } catch(e) {
    console.warn("[SAPI5] defineProperty failed:", e);
    window.speechSynthesis = edgeTtsMock;
  }
  window.SpeechSynthesisUtterance = function(text) {
    console.log("[SAPI5] new SpeechSynthesisUtterance");
    this.text = text; this.rate = 1; this.pitch = 1; this.volume = 1;
    this.voice = null; this.lang = "";
    this.onstart = null; this.onend = null; this.onerror = null; this.onpause = null; this.onresume = null;
  };
  const supportsSpeech = true;
  const speech = window.speechSynthesis;
  console.log("[SAPI5] Hijack complete — offline SAPI5 mode");

  // 处理后端返回的音频数据
  function edgeTtsPlayAudio(base64Data, text) {
    if (!edgeUtterance || edgeTtsSegmentText !== text) {
      console.warn("[SAPI5] stale audio response, ignoring");
      return;
    }
    if (!base64Data) {
      console.warn("[SAPI5] empty audio data, skip segment");
      var u = edgeUtterance; edgeSpeaking = false; edgeUtterance = null;
      if (u && u.onend) u.onend({ type: 'end' });
      return;
    }
    var gen = edgeAudioGen;
    try {
      var binaryStr = atob(base64Data);
      var len = binaryStr.length;
      var bytes = new Uint8Array(len);
      for (var i = 0; i < len; i++) bytes[i] = binaryStr.charCodeAt(i);
      edgeAudioCtx.decodeAudioData(bytes.buffer, function(buffer) {
        if (gen !== edgeAudioGen) { console.log("[SAPI5] stale decodeAudioData, ignoring"); return; }
        if (!edgeUtterance) return;
        var source = edgeAudioCtx.createBufferSource();
        source.buffer = buffer;
        var gain = edgeAudioCtx.createGain();
        gain.gain.value = 1;
        source.connect(gain);
        gain.connect(edgeAudioCtx.destination);
        edgeAudioSrc = source;
        edgeAudioGain = gain;
        if (edgeAudioCtx.state === 'suspended') edgeAudioCtx.resume();
        source.start(0);
        source.onended = function() {
          console.log("[SAPI5] audio playback ended");
          edgeSpeaking = false;
          edgeAudioSrc = null;
          edgeAudioGain = null;
          var u = edgeUtterance;
          edgeUtterance = null;
          if (u && u.onend) u.onend({ type: 'end' });
        };
      }, function(err) {
        if (gen !== edgeAudioGen) return;
        console.error("[SAPI5] decodeAudioData error:", err);
        edgeSpeaking = false;
        var u = edgeUtterance;
        edgeUtterance = null;
        if (u && u.onend) u.onend({ type: 'end' });
      });
    } catch(e) {
      console.error("[SAPI5] audio playback error:", e);
      edgeSpeaking = false;
      var u = edgeUtterance; edgeUtterance = null;
      if (u && u.onend) u.onend({ type: 'end' });
    }
  }
  // --- EDGE-TTS HIJACK END ---

  /** @type {{ scrollTop: number, zoom: number, theme: 'light'|'dark'|'sepia', epubCfi?: string | null, ttsRate: number, ttsVoiceUri?: string | null, ttsAutoScroll: boolean, ttsLastAnchor?: string | null }} */
  const DEFAULT_PROGRESS = {
    scrollTop: 0,
    zoom: 1,
    theme: "light",
    epubCfi: null,
    ttsRate: 1,
    ttsVoiceUri: null,
    ttsAutoScroll: true,
    ttsLastAnchor: null,
  };

  /** @type {{ scrollTop: number, zoom: number, theme: 'light'|'dark'|'sepia', epubCfi?: string | null, ttsRate: number, ttsVoiceUri?: string | null, ttsAutoScroll: boolean, ttsLastAnchor?: string | null }} */
  let progress = { ...DEFAULT_PROGRESS };

  /** @type {string | null} */
  let bookUri = null;

  /** @type {'epub' | 'txt' | 'md'} */
  let bookType = "txt";

  /** @type {string | null} */
  let textContent = null;

  /** @type {any} */
  let epubBook = null;

  /** @type {any} */
  let epubRendition = null;

  let saveTimer = null;

  /** @type {Array<{label: string, href: string, level: number}>} */
  let tableOfContents = [];

  /** @type {Array<{ text: string, anchor: string, anchorBase: string, element: HTMLElement | null }>} */
  let ttsSegments = [];
  let ttsCurrentIndex = 0;
  let ttsRunId = 0;
  let ttsIsPlaying = false;
  let ttsIsPaused = false;
  let ttsPendingEpubContinuation = false;
  /** @type {number} 最近一次 TTS 活动（onstart/onend/onresume）的时间戳，用于 watchdog 检测引擎卡死 */
  let ttsLastActivityAt = 0;
  let ttsBuilding = false;
  let ttsLastDetectedLang = null;

  /** @type {SpeechSynthesisVoice | null} */
  let ttsSessionVoice = null;
  /** @type {string | null} */
  let ttsSessionLang = null;

  /** @type {number | null} */
  let ttsExpectedSpineIndex = null;

  /** @type {HTMLElement | null} */
  let ttsActiveElement = null;

  /** @type {number | null} */
  let ttsKeepaliveTimer = null;

  /** @type {SpeechSynthesisVoice[]} */
  let ttsVoices = [];
  let voicePollTimer = null;

  function normalizeProgress(raw) {
    const merged = {
      ...DEFAULT_PROGRESS,
      ...(raw || {}),
    };

    merged.zoom = Math.min(4, Math.max(0.5, Number(merged.zoom) || 1));
    merged.ttsRate = clampTtsRate(merged.ttsRate);
    merged.ttsAutoScroll = Boolean(merged.ttsAutoScroll);

    if (
      merged.theme !== "light" &&
      merged.theme !== "dark" &&
      merged.theme !== "sepia"
    ) {
      merged.theme = "light";
    }

    return merged;
  }

  function clampTtsRate(rate) {
    const numeric = Number(rate);
    if (!Number.isFinite(numeric)) {
      return 1;
    }
    return Math.min(2, Math.max(0.5, numeric));
  }

  function normalizeSpeakText(text) {
    if (!text) return "";
    return String(text).replace(/\s+/g, " ").trim();
  }

  function getDefaultSpeechChunkMaxLen(text) {
    // SAPI5 本地语音，每段开销主要是 Python 启动时间，约 500ms
    // 每段 ~10 秒朗读量即可
    const rate = clampTtsRate(progress?.ttsRate ?? 1);
    if (rate <= 0.75) return 600;
    if (rate <= 1) return 800;
    return 1000;
  }

  function splitTextForSpeech(text, maxLen) {
    const resolvedMaxLen = Number(maxLen) > 0 ? Number(maxLen) : getDefaultSpeechChunkMaxLen(text);
    const normalized = normalizeSpeakText(text);
    if (!normalized) return [];
    if (normalized.length <= resolvedMaxLen) return [normalized];

    const sentenceLike = normalized.match(
      /[^。！？!?；;:：,.，]+[。！？!?；;:：,.，]*/g,
    ) || [normalized];
    const chunks = [];
    let buffer = "";

    sentenceLike.forEach((part) => {
      const piece = part.trim();
      if (!piece) return;

      const candidate = buffer ? `${buffer} ${piece}` : piece;
      if (candidate.length <= resolvedMaxLen) {
        buffer = candidate;
        return;
      }

      if (buffer) {
        chunks.push(buffer);
        buffer = "";
      }

      if (piece.length <= resolvedMaxLen) {
        buffer = piece;
        return;
      }

      for (let i = 0; i < piece.length; i += resolvedMaxLen) {
        chunks.push(piece.slice(i, i + resolvedMaxLen));
      }
    });

    if (buffer) {
      chunks.push(buffer);
    }

    return chunks.filter(Boolean);
  }

  function pushSegments(segments, text, anchorBase, element) {
    const chunks = splitTextForSpeech(text);
    chunks.forEach((chunk, idx) => {
      segments.push({
        text: chunk,
        anchor: `${anchorBase}::${idx}`,
        anchorBase,
        element,
      });
    });
  }

  function setTheme(theme) {
    document.body.dataset.theme = theme;
    themeSelect.value = theme;
  }

  function setZoom(zoom) {
    progress.zoom = Math.min(4, Math.max(0.5, zoom));
    zoomLabel.textContent = `${Math.round(progress.zoom * 100)}%`;
  }

  function applyZoomToText() {
    contentRoot.style.fontSize = `${progress.zoom * 16}px`;
  }

  function setTtsState(message) {
    if (!ttsStateLabel) return;
    ttsStateLabel.textContent = message;
  }

  function refreshTtsControlsSoon() {
    setTimeout(() => {
      refreshTtsControls();
    }, 80);
    setTimeout(() => {
      refreshTtsControls();
    }, 220);
  }

  function refreshTtsPlayButton() {
    const isActivelyPlaying = Boolean(
      supportsSpeech && speech && speech.speaking && !speech.paused,
    );
    ttsPlayPauseBtn.classList.toggle("tts-muted", !isActivelyPlaying);

    if (!supportsSpeech) {
      ttsPlayPauseBtn.textContent = "🎧";
      ttsPlayPauseBtn.disabled = true;
      ttsPlayPauseBtn.title = "当前环境不支持听书";
      return;
    }

    if (ttsBuilding) {
      ttsPlayPauseBtn.textContent = "🎧";
      ttsPlayPauseBtn.title = "正在准备听书…";
      ttsPlayPauseBtn.disabled = true;
      return;
    }

    ttsPlayPauseBtn.disabled = false;
    ttsPlayPauseBtn.textContent = "🎧";

    if (speech && speech.paused && speech.speaking) {
      ttsPlayPauseBtn.title = "继续听书";
      return;
    }

    if (speech && speech.speaking) {
      ttsPlayPauseBtn.title = "暂停听书";
      return;
    }

    ttsPlayPauseBtn.title = "开始听书";
  }

  function refreshTtsControls() {
    refreshTtsPlayButton();
    ttsRateSelect.value = String(progress.ttsRate);
    ttsAutoScrollInput.checked = Boolean(progress.ttsAutoScroll);

    if (!supportsSpeech) {
      ttsRateSelect.disabled = true;
      ttsVoiceSelect.disabled = true;
      ttsAutoScrollInput.disabled = true;
      setTtsState("当前环境不支持听书");
      return;
    }

    ttsRateSelect.disabled = false;
    ttsAutoScrollInput.disabled = false;
    ttsVoiceSelect.disabled = ttsVoices.length === 0;
  }

  function getSelectedVoice() {
    if (!supportsSpeech || !progress.ttsVoiceUri) return null;

    // Always resolve against the latest runtime voices first.
    const runtimeVoices = collectRuntimeVoices();
    const runtimeMatch = runtimeVoices.find(
      (v) => v && v.voiceURI === progress.ttsVoiceUri,
    );
    if (runtimeMatch) {
      return runtimeMatch;
    }

    return ttsVoices.find((v) => v.voiceURI === progress.ttsVoiceUri) || null;
  }

  function dedupeVoices(voices) {
    const map = new Map();
    (voices || []).forEach((voice) => {
      if (!voice || !voice.voiceURI) return;
      if (!map.has(voice.voiceURI)) {
        map.set(voice.voiceURI, voice);
      }
    });
    return Array.from(map.values());
  }

  function collectRuntimeVoices() {
    if (!supportsSpeech || !speech) return [];
    return dedupeVoices(
      (speech.getVoices() || []).filter((voice) => voice && voice.voiceURI),
    );
  }

  function detectTextLang(text, fallbackLang) {
    const value = String(text || "");
    const cjkCount = (value.match(/[\u3400-\u9fff]/g) || []).length;
    const latinCount = (value.match(/[A-Za-z]/g) || []).length;
    const digitCount = (value.match(/\d/g) || []).length;

    if (latinCount > cjkCount) {
      return "en-US";
    }
    if (cjkCount > latinCount) {
      return "zh-CN";
    }
    if (digitCount > 0 && fallbackLang) {
      return fallbackLang;
    }
    return fallbackLang || "en-US";
  }

  function pickVoiceByLang(lang) {
    const normalized = String(lang || "").toLowerCase();
    const prefix = normalized.startsWith("zh")
      ? "zh"
      : normalized.startsWith("en")
        ? "en"
        : normalized.split("-")[0];
    if (!prefix) return null;

    const allVoices = collectRuntimeVoices();
    const voices = allVoices.length > 0 ? allVoices : ttsVoices;

    const defaultVoice = voices.find(
      (voice) =>
        (voice.lang || "").toLowerCase().startsWith(prefix) && voice.default,
    );
    if (defaultVoice) {
      return defaultVoice;
    }

    return (
      voices.find((voice) =>
        (voice.lang || "").toLowerCase().startsWith(prefix),
      ) || null
    );
  }

  function resolveUtteranceVoiceAndLang(text) {
    const selectedVoice = getSelectedVoice();
    if (selectedVoice) {
      const selectedLang =
        selectedVoice.lang || detectTextLang(text, ttsLastDetectedLang);
      ttsLastDetectedLang = selectedLang || ttsLastDetectedLang;
      return { voice: selectedVoice, lang: selectedLang };
    }

    // 自动模式：会话内锁定同一个 voice，避免长时间播放中频繁换声导致“沙哑/不清晰”
    if (ttsSessionVoice) {
      return { voice: ttsSessionVoice, lang: ttsSessionLang || ttsSessionVoice.lang || null };
    }

    const autoLang = detectTextLang(text, ttsLastDetectedLang);
    const autoVoice = pickVoiceByLang(autoLang);
    const resolvedLang = autoVoice?.lang || autoLang;
    ttsLastDetectedLang = resolvedLang || ttsLastDetectedLang;

    ttsSessionVoice = autoVoice || null;
    ttsSessionLang = resolvedLang || null;

    return { voice: autoVoice, lang: resolvedLang };
  }

  function continueEpubAfterNavigation(runId) {
    if (runId !== ttsRunId) return;
    if (!ttsIsPlaying || ttsIsPaused) return;
    if (!ttsPendingEpubContinuation) return;
    if (bookType !== "epub" || !epubRendition) return;

    const maxAttempts = 10;
    const delayMs = 350;

    const tryRecoverEpubView = async () => {
      try {
        if (!epubRendition) return false;
        const contents = epubRendition.getContents() || [];
        if (contents.length > 0) return true;

        // 1) 优先回到最近保存的 CFI（通常能把 iframe 重新渲染出来）
        try {
          await epubRendition.display(progress.epubCfi || undefined);
        } catch (_e1) {
          // ignore
        }

        const contentsAfter = epubRendition.getContents() || [];
        if (contentsAfter.length > 0) return true;

        // 2) 用 spineItems 做兜底跳转到下一节（避免 next()/relocated 偶发失灵）
        const loc = epubRendition.currentLocation && epubRendition.currentLocation();
        const index = loc?.start?.index;
        const spineItems = epubBook?.spine?.spineItems;
        if (
          Number.isFinite(index) &&
          spineItems &&
          spineItems.length > 0 &&
          index + 1 < spineItems.length
        ) {
          try {
            await epubRendition.display(spineItems[index + 1].href);
          } catch (_e2) {
            // ignore
          }
        }

        return (epubRendition.getContents() || []).length > 0;
      } catch (_e) {
        return false;
      }
    };

    const tryStart = (attempt) => {
      if (runId !== ttsRunId) return;
      if (!ttsIsPlaying || ttsIsPaused) return;
      if (!ttsPendingEpubContinuation) return;

      // 校验是否真的切到了目标章节（有时内容还在上一章但 getContents 不为空）
      if (ttsExpectedSpineIndex !== null && epubRendition && epubBook) {
        try {
          const loc = epubRendition.currentLocation && epubRendition.currentLocation();
          const curIndex = loc?.start?.index;
          const spineItems = epubBook?.spine?.spineItems;
          if (
            Number.isFinite(ttsExpectedSpineIndex) &&
            Number.isFinite(curIndex) &&
            spineItems &&
            spineItems.length > ttsExpectedSpineIndex
          ) {
            if (curIndex < ttsExpectedSpineIndex) {
              void epubRendition.display(spineItems[ttsExpectedSpineIndex].href);
            }
          }
        } catch (_e) {
          // ignore
        }
      }

      // 中途尝试一次恢复（处理“章节结束后页面空白/加载失效”）
      if (attempt === 4) {
        void tryRecoverEpubView();
      }

      const segs = buildEpubSegments();
      if (!segs.length && attempt < maxAttempts) {
        setTimeout(() => tryStart(attempt + 1), delayMs);
        return;
      }

      if (!segs.length) {
        // 最后再救一次：如果恢复成功，就再试一次分段
        void tryRecoverEpubView().then((ok) => {
          if (runId !== ttsRunId) return;
          if (!ttsIsPlaying || ttsIsPaused) return;
          if (!ttsPendingEpubContinuation) return;

          if (ok) {
            const segs2 = buildEpubSegments();
            if (segs2.length) {
              ttsPendingEpubContinuation = false;
              ttsExpectedSpineIndex = null;
              ttsSegments = segs2;
              speakSegment(runId, 0);
              return;
            }
          }

          ttsPendingEpubContinuation = false;
          ttsExpectedSpineIndex = null;
          finishReadAloud("听书已完成");
        });
        return;
      }

      ttsPendingEpubContinuation = false;
      ttsExpectedSpineIndex = null;
      ttsSegments = segs;
      speakSegment(runId, 0);
    };

    // 给 iframe 一点时间渲染
    setTimeout(() => tryStart(0), 300);
  }

  function updateVoiceOptions() {
    ttsVoiceSelect.innerHTML = "";

    if (!supportsSpeech) {
      const option = document.createElement("option");
      option.value = "";
      option.textContent = "不支持听书";
      ttsVoiceSelect.appendChild(option);
      return;
    }

    const defaultOption = document.createElement("option");
    defaultOption.value = "";
    defaultOption.textContent = "系统默认（自动中英）";
    ttsVoiceSelect.appendChild(defaultOption);

    ttsVoices.forEach((voice) => {
      const option = document.createElement("option");
      option.value = voice.voiceURI;
      option.textContent = `${voice.name} (${voice.lang})`;
      ttsVoiceSelect.appendChild(option);
    });

    if (
      progress.ttsVoiceUri &&
      ttsVoices.some((v) => v.voiceURI === progress.ttsVoiceUri)
    ) {
      ttsVoiceSelect.value = progress.ttsVoiceUri;
    } else {
      // Keep empty value as true "system default / auto language" mode.
      progress.ttsVoiceUri = null;
      ttsVoiceSelect.value = "";
    }
  }

  function loadVoices() {
    if (!supportsSpeech) return;
    const nextVoices = collectRuntimeVoices();
    const changed =
      nextVoices.length !== ttsVoices.length ||
      nextVoices.some(
        (voice, idx) => voice.voiceURI !== ttsVoices[idx]?.voiceURI,
      );

    if (!changed) {
      return;
    }

    ttsVoices = nextVoices;
    updateVoiceOptions();
    refreshTtsControls();
  }

  function getCurrentReadAnchor() {
    if (ttsSegments.length > 0 && ttsSegments[ttsCurrentIndex]) {
      return ttsSegments[ttsCurrentIndex].anchorBase;
    }
    return progress.ttsLastAnchor || null;
  }

  async function restartReadAloudFromCurrentAnchor() {
    const anchor = getCurrentReadAnchor();
    stopReadAloud({ silent: true, clearAnchor: false });
    invalidateTtsQueue();

    if (anchor) {
      progress.ttsLastAnchor = anchor;
    }

    ttsLastDetectedLang = null;
    await startReadAloud(anchor, { allowSavedAnchorFallback: Boolean(anchor) });
  }

  function startVoicePolling() {
    if (!supportsSpeech) return;

    if (voicePollTimer) {
      clearInterval(voicePollTimer);
    }

    let attempts = 0;
    voicePollTimer = setInterval(() => {
      attempts += 1;
      loadVoices();

      if (attempts >= 12) {
        clearInterval(voicePollTimer);
        voicePollTimer = null;
      }
    }, 500);
  }

  function clearActiveTtsHighlight() {
    if (!ttsActiveElement) return;

    if (ttsActiveElement.ownerDocument === document) {
      ttsActiveElement.classList.remove("ttsActive");
    } else if (ttsActiveElement.dataset.readerTtsInlineHighlight === "1") {
      ttsActiveElement.style.outline = "";
      ttsActiveElement.style.outlineOffset = "";
      ttsActiveElement.style.backgroundColor = "";
      delete ttsActiveElement.dataset.readerTtsInlineHighlight;
    }

    ttsActiveElement = null;
  }

  function setActiveTtsSegment(segment) {
    clearActiveTtsHighlight();

    if (!segment || !segment.element) {
      return;
    }

    ttsActiveElement = segment.element;

    if (segment.element.ownerDocument === document) {
      segment.element.classList.add("ttsActive");
    } else {
      segment.element.dataset.readerTtsInlineHighlight = "1";
      segment.element.style.outline = "2px solid rgba(87, 156, 255, 0.95)";
      segment.element.style.outlineOffset = "2px";
      segment.element.style.backgroundColor = "rgba(87, 156, 255, 0.12)";
    }

    if (progress.ttsAutoScroll) {
      try {
        segment.element.scrollIntoView({ behavior: "smooth", block: "center" });
      } catch (_e) {
        // ignore scroll failures
      }
    }
  }

  function invalidateTtsQueue() {
    ttsSegments = [];
    ttsCurrentIndex = 0;
    ttsPendingEpubContinuation = false;
    ttsLastDetectedLang = null;
    clearActiveTtsHighlight();
  }

  function scheduleSave() {
    if (saveTimer) {
      clearTimeout(saveTimer);
    }

    saveTimer = setTimeout(() => {
      let epubCfi = null;
      if (bookType === "epub" && epubRendition) {
        try {
          const loc = epubRendition.currentLocation();
          if (loc && loc.start && loc.start.cfi) {
            epubCfi = loc.start.cfi;
          }
        } catch (_e) {
          // ignore
        }
      }

      vscode.postMessage({
        type: "reader:saveProgress",
        progress: {
          scrollTop: scroller.scrollTop,
          zoom: progress.zoom,
          theme: progress.theme,
          epubCfi,
          ttsRate: progress.ttsRate,
          ttsVoiceUri: progress.ttsVoiceUri || undefined,
          ttsAutoScroll: progress.ttsAutoScroll,
          ttsLastAnchor: progress.ttsLastAnchor || undefined,
        },
      });
    }, 250);
  }

  function stopReadAloud(options = {}) {
    const { silent = false, clearAnchor = false } = options;

    ttsRunId += 1;
    ttsIsPlaying = false;
    ttsIsPaused = false;
    ttsBuilding = false;
    ttsPendingEpubContinuation = false;
    ttsLastDetectedLang = null;
    ttsExpectedSpineIndex = null;
    ttsSessionVoice = null;
    ttsSessionLang = null;
    ttsLastActivityAt = 0;
    stopTtsKeepalive();

    if (supportsSpeech) {
      speech.cancel();
    }

    clearActiveTtsHighlight();

    if (clearAnchor) {
      progress.ttsLastAnchor = null;
    }

    if (!silent) {
      setTtsState("听书已停止");
    }

    refreshTtsControls();
    scheduleSave();
  }

  function finishReadAloud(message) {
    ttsIsPlaying = false;
    ttsIsPaused = false;
    ttsPendingEpubContinuation = false;
    ttsExpectedSpineIndex = null;
    ttsSessionVoice = null;
    ttsSessionLang = null;
    stopTtsKeepalive();
    clearActiveTtsHighlight();
    if (message) {
      setTtsState(message);
    }
    refreshTtsControls();
    scheduleSave();
  }

  function findSegmentIndexByAnchor(segments, anchor) {
    if (!anchor) return -1;

    const exactAnchor = segments.findIndex((s) => s.anchor === anchor);
    if (exactAnchor >= 0) return exactAnchor;

    const exactBase = segments.findIndex((s) => s.anchorBase === anchor);
    if (exactBase >= 0) return exactBase;

    return segments.findIndex(
      (s) => s.anchor.startsWith(anchor) || s.anchorBase.startsWith(anchor),
    );
  }

  function getCurrentVisibleAnchor(segments) {
    if (!segments || segments.length === 0) return null;

    if (bookType === "epub") {
      for (const segment of segments) {
        if (
          !segment.element ||
          typeof segment.element.getBoundingClientRect !== "function"
        )
          continue;
        const rect = segment.element.getBoundingClientRect();
        if (rect.bottom > 48) {
          return segment.anchorBase;
        }
      }
      return segments[0].anchorBase;
    }

    const targetTop = scroller.scrollTop + 24;
    for (const segment of segments) {
      if (!segment.element) continue;
      if (segment.element.offsetTop >= targetTop) {
        return segment.anchorBase;
      }
    }

    return segments[0].anchorBase;
  }

  // 获取选中的文本内容（支持主窗口和 EPUB iframe）
  function getSelectedText() {
    let selectedText = "";

    // 1. 先检查主窗口的选中
    const selection = window.getSelection();
    if (selection && selection.rangeCount > 0) {
      selectedText = selection.toString().trim();
      console.log("[TTS选中] 主窗口选中的文本:", selectedText);
    }

    // 2. 如果主窗口没有选中，检查 EPUB iframe
    if (!selectedText && bookType === "epub" && epubRendition) {
      try {
        const contents = epubRendition.getContents();
        if (contents && contents.length > 0) {
          for (let i = 0; i < contents.length; i++) {
            const doc = contents[i].document;
            if (!doc) continue;

            const iframeSelection = doc.getSelection();
            if (iframeSelection) {
              const iframeText = iframeSelection.toString().trim();
              if (iframeText) {
                selectedText = iframeText;
                console.log("[TTS选中] EPUB iframe 选中的文本:", selectedText);
                break;
              }
            }
          }
        }
      } catch (e) {
        console.error("[TTS选中] 检查 EPUB iframe 失败:", e);
      }
    }

    console.log("[TTS选中] 最终选中文本长度:", selectedText.length);

    if (!selectedText || selectedText.length < 3) {
      console.log("[TTS选中] 文本太短或为空，忽略");
      return null;
    }

    console.log(
      "[TTS选中] ✓ 成功获取选中文本，前50字符:",
      selectedText.substring(0, 50),
    );

    const normalized = normalizeSpeakText(selectedText);
    return normalized;
  }

  // 通过 DOM 选区直接定位锚点（比分片文本匹配更稳定）
  function findAnchorByDomSelection(segments) {
    if (!segments || segments.length === 0) return null;

    // 1) 主窗口
    try {
      const sel = window.getSelection();
      if (sel && sel.rangeCount > 0) {
        const range = sel.getRangeAt(0);
        const node = range?.startContainer;
        if (node) {
          for (const seg of segments) {
            if (!seg?.element) continue;
            if (seg.element.ownerDocument !== document) continue;
            if (seg.element === node || seg.element.contains(node)) {
              return seg.anchorBase;
            }
          }
        }
      }
    } catch (_e) {
      // ignore
    }

    // 2) EPUB iframe
    if (bookType === "epub" && epubRendition) {
      try {
        const contents = epubRendition.getContents() || [];
        for (const content of contents) {
          const doc = content?.document;
          if (!doc) continue;

          const sel = doc.getSelection && doc.getSelection();
          if (!sel || sel.rangeCount <= 0) continue;
          const range = sel.getRangeAt(0);
          const node = range?.startContainer;
          if (!node) continue;

          for (const seg of segments) {
            if (!seg?.element) continue;
            if (seg.element.ownerDocument !== doc) continue;
            if (seg.element === node || seg.element.contains(node)) {
              return seg.anchorBase;
            }
          }
        }
      } catch (_e) {
        // ignore
      }
    }

    return null;
  }

  // 在 segments 中查找包含选中文本的段落
  function findAnchorByText(segments, selectedText) {
    if (!selectedText || !segments || segments.length === 0) {
      console.log(
        "[TTS匹配] 参数无效 - selectedText:",
        !!selectedText,
        "segments:",
        segments?.length,
      );
      return null;
    }

    console.log("[TTS匹配] 开始在", segments.length, "个段落中查找匹配");
    console.log("[TTS匹配] 搜索文本:", selectedText.substring(0, 50));

    // 精确匹配：segment 包含选中文本
    for (let i = 0; i < segments.length; i++) {
      const segment = segments[i];
      if (segment.text.includes(selectedText)) {
        console.log(
          "[TTS匹配] ✓ 精确匹配成功！段落索引:",
          i,
          "锚点:",
          segment.anchorBase,
        );
        console.log("[TTS匹配] 匹配的段落文本:", segment.text.substring(0, 50));
        return segment.anchorBase;
      }
    }

    console.log("[TTS匹配] 精确匹配失败，尝试模糊匹配");

    // 模糊匹配：使用前30个字符
    const searchHead = selectedText.substring(
      0,
      Math.min(30, selectedText.length),
    );
    console.log("[TTS匹配] 模糊匹配关键词:", searchHead);

    for (let i = 0; i < segments.length; i++) {
      const segment = segments[i];
      if (segment.text.includes(searchHead)) {
        console.log(
          "[TTS匹配] ✓ 模糊匹配成功！段落索引:",
          i,
          "锚点:",
          segment.anchorBase,
        );
        return segment.anchorBase;
      }
    }

    console.log("[TTS匹配] ✗ 未找到匹配的段落");
    return null;
  }

  function speakSegment(runId, index) {
    if (!supportsSpeech || runId !== ttsRunId) return;

    if (index >= ttsSegments.length) {
      if (bookType === "epub" && epubRendition) {
        ttsPendingEpubContinuation = true;
        setTtsState("正在继续下一章…");

        // 记录期望跳转到的 spine index，后续用于校验是否真的换章
        try {
          const loc = epubRendition.currentLocation && epubRendition.currentLocation();
          const curIndex = loc?.start?.index;
          if (Number.isFinite(curIndex)) {
            ttsExpectedSpineIndex = curIndex + 1;
          } else {
            ttsExpectedSpineIndex = null;
          }
        } catch (_e) {
          ttsExpectedSpineIndex = null;
        }

        // 安全兜底：若 relocated 事件 15 秒内未触发（已到书尾或导航失败），直接结束
        // 注意：长时间听书后章节加载可能变慢，给足够时间
        const safetyTimer = setTimeout(() => {
          if (runId !== ttsRunId) return;
          if (ttsPendingEpubContinuation) {
            ttsPendingEpubContinuation = false;
            ttsExpectedSpineIndex = null;
            finishReadAloud("听书已完成");
          }
        }, 15000);

        try {
          // 优先按 spineItems 直接 display 下一章，避免 next() 在 scrolled-doc 下只翻页
          let maybePromise = null;
          const loc = epubRendition.currentLocation && epubRendition.currentLocation();
          const curIndex = loc?.start?.index;
          const spineItems = epubBook?.spine?.spineItems;
          if (
            Number.isFinite(curIndex) &&
            spineItems &&
            spineItems.length > 0 &&
            curIndex + 1 < spineItems.length
          ) {
            maybePromise = epubRendition.display(spineItems[curIndex + 1].href);
          } else {
            maybePromise = epubRendition.next();
          }
          if (maybePromise && typeof maybePromise.then === "function") {
            maybePromise.then(() => {
              // 有些情况下 relocated 不触发，promise resolve 后也要主动续读
              continueEpubAfterNavigation(runId);
            });
            maybePromise.catch(() => {
              clearTimeout(safetyTimer);
              if (runId !== ttsRunId) return;
              ttsPendingEpubContinuation = false;
              ttsExpectedSpineIndex = null;
              finishReadAloud("听书已完成");
            });
          }
        } catch (_e) {
          clearTimeout(safetyTimer);
          ttsPendingEpubContinuation = false;
          ttsExpectedSpineIndex = null;
          finishReadAloud("听书已完成");
        }
        return;
      }

      finishReadAloud("听书已完成");
      return;
    }

    const segment = ttsSegments[index];
    const utterance = new SpeechSynthesisUtterance(segment.text);
    const resolvedVoiceLang = resolveUtteranceVoiceAndLang(segment.text);

    utterance.rate = progress.ttsRate;
    if (resolvedVoiceLang.voice) {
      utterance.voice = resolvedVoiceLang.voice;
    }
    if (resolvedVoiceLang.lang) {
      utterance.lang = resolvedVoiceLang.lang;
    }

    utterance.onstart = () => {
      if (runId !== ttsRunId) return;
      ttsLastActivityAt = Date.now();
      ttsCurrentIndex = index;
      ttsIsPlaying = true;
      ttsIsPaused = false;
      progress.ttsLastAnchor = segment.anchorBase;

      setActiveTtsSegment(segment);
      setTtsState("听书播放中");
      refreshTtsControls();
      scheduleSave();
    };

    utterance.onpause = () => {
      if (runId !== ttsRunId) return;
      ttsIsPlaying = true;
      ttsIsPaused = true;
      setTtsState("听书已暂停");
      refreshTtsControlsSoon();
    };

    utterance.onresume = () => {
      if (runId !== ttsRunId) return;
      ttsLastActivityAt = Date.now();
      ttsIsPlaying = true;
      ttsIsPaused = false;
      setTtsState("听书播放中");
      refreshTtsControlsSoon();
    };

    utterance.onend = () => {
      if (runId !== ttsRunId) return;
      ttsLastActivityAt = Date.now();
      speakSegment(runId, index + 1);
    };

    utterance.onerror = (event) => {
      if (runId !== ttsRunId) return;
      const errType = String(event.error || "");
      // interrupted/canceled 是我们主动调用 speech.cancel() 时的正常副产物，忽略
      if (errType === "interrupted" || errType === "canceled") return;
      console.warn("TTS error:", errType, event);
      // 致命错误：停止
      if (errType === "synthesis-unavailable" || errType === "synthesis-failed") {
        finishReadAloud(`听书异常：${errType}`);
        return;
      }
      // 其余短暂错误：跳过当前片段，继续下一段
      setTimeout(() => speakSegment(runId, index + 1), 200);
    };

    speech.speak(utterance);
  }

  function startTtsKeepalive() {
    stopTtsKeepalive();
    // Chrome/Electron WebSpeechAPI 已知 bug：长时间播放后语音引擎会静默（utterance.onend 不触发）。
    // 升级为 watchdog：
    //   1. 正在播放时每 7s 调用 resume() 重置引擎计时器，防止静默；
    //   2. 若已超过 12s 无任何活动（onstart/onend/onresume），判定引擎卡死，从上次锚点重启。
    ttsLastActivityAt = Date.now();
    ttsKeepaliveTimer = setInterval(() => {
      if (!supportsSpeech || !speech) return;
      if (!ttsIsPlaying || ttsIsPaused || ttsPendingEpubContinuation) return;

      if (speech.speaking && !speech.paused) {
        // 引擎在说话：定期 resume() 保活
        try { speech.resume(); } catch (_e) {}
      } else {
        // 引擎不在说话但我们认为应该在播放：检查是否卡死
        const idleSec = (Date.now() - ttsLastActivityAt) / 1000;
        if (idleSec > 12 && ttsIsPlaying && !ttsIsPaused) {
          console.warn("[TTS watchdog] 引擎已静默", idleSec.toFixed(1), "秒，从锚点重新启动:", progress.ttsLastAnchor);
          const anchorToRestore = progress.ttsLastAnchor || null;
          stopReadAloud({ silent: true });
          setTimeout(() => {
            if (ttsIsPlaying) return; // 用户已手动操作则放弃
            startReadAloud(anchorToRestore, { allowSavedAnchorFallback: true });
          }, 300);
        }
      }
    }, 7000);
  }

  function stopTtsKeepalive() {
    if (ttsKeepaliveTimer) {
      clearInterval(ttsKeepaliveTimer);
      ttsKeepaliveTimer = null;
    }
  }

  async function startReadAloud(preferredAnchor, options = {}) {
    const { allowSavedAnchorFallback = false, useSelection = false } = options;

    if (!supportsSpeech) {
      setTtsState("当前环境不支持听书");
      refreshTtsControls();
      return;
    }

    if (ttsBuilding) {
      return;
    }

    // 在构建 segments 之前先保存选中的文本
    let savedSelectedText = null;
    if (useSelection) {
      console.log("[TTS流程] useSelection=true，开始获取选中文本");
      savedSelectedText = getSelectedText();
      if (savedSelectedText) {
        console.log("[TTS流程] ✓ 已保存选中文本");
      } else {
        console.log("[TTS流程] ✗ 未能获取选中文本");
      }
    } else {
      console.log("[TTS流程] useSelection=false，跳过选中文本检测");
    }

    ttsBuilding = true;
    ttsLastDetectedLang = null;
    ttsSessionVoice = null;
    ttsSessionLang = null;
    refreshTtsControls();
    setTtsState("正在准备朗读内容…");

    try {
      const segments = await buildReadAloudSegments();
      if (!segments.length) {
        setTtsState("没有可朗读的文本");

        ttsIsPlaying = false;
        ttsIsPaused = false;
        refreshTtsControls();
        return;
      }

      ttsSegments = segments;

      // 如果有选区，优先用 DOM 选区定位锚点；失败再用文本匹配
      let selectedAnchor = null;
      if (useSelection) {
        console.log("[TTS流程] 在segments中定位选区锚点...");
        selectedAnchor = findAnchorByDomSelection(segments);
        if (!selectedAnchor && savedSelectedText) {
          selectedAnchor = findAnchorByText(segments, savedSelectedText);
        }
        if (selectedAnchor) {
          console.log("[TTS流程] ✓ 找到选中文本的锚点:", selectedAnchor);
        } else {
          console.log("[TTS流程] ✗ 未找到选中文本的锚点");
        }
        // 清除选中状态（主窗口和 EPUB iframe）
        try {
          window.getSelection()?.removeAllRanges();

          // 清除 EPUB iframe 的选中
          if (bookType === "epub" && epubRendition) {
            const contents = epubRendition.getContents();
            if (contents && contents.length > 0) {
              for (const content of contents) {
                const doc = content?.document;
                if (doc) {
                  doc.getSelection()?.removeAllRanges();
                }
              }
            }
          }
          console.log("[TTS流程] 已清除文本选中状态");
        } catch (e) {
          console.error("[TTS流程] 清除选中状态失败:", e);
        }
      }

      const visibleAnchor = getCurrentVisibleAnchor(segments);
      const savedAnchor = allowSavedAnchorFallback
        ? progress.ttsLastAnchor
        : null;

      console.log("[TTS流程] 锚点优先级检查:");
      console.log("  - 选中文本锚点:", selectedAnchor || "无");
      console.log("  - 指定锚点:", preferredAnchor || "无");
      console.log("  - 可见位置锚点:", visibleAnchor || "无");
      console.log("  - 保存的锚点:", savedAnchor || "无");

      const startAnchor =
        selectedAnchor ||
        preferredAnchor ||
        visibleAnchor ||
        savedAnchor ||
        segments[0].anchorBase;

      console.log("[TTS流程] ➤ 最终使用的锚点:", startAnchor);

      let startIndex = findSegmentIndexByAnchor(segments, startAnchor);
      console.log(
        "[TTS流程] 锚点对应的段落索引:",
        startIndex,
        "/",
        segments.length,
      );
      if (startIndex < 0) {
        startIndex = 0;
      }

      ttsRunId += 1;
      const runId = ttsRunId;

      speech.cancel();
      ttsIsPlaying = true;
      ttsIsPaused = false;
      ttsPendingEpubContinuation = false;
      ttsCurrentIndex = startIndex;

      startTtsKeepalive();
      speakSegment(runId, startIndex);
    } catch (e) {
      console.error("Read aloud failed:", e);
      setTtsState(`听书失败：${e?.message || e}`);
      ttsIsPlaying = false;
      ttsIsPaused = false;
    } finally {
      ttsBuilding = false;
      refreshTtsControls();
    }
  }

  async function toggleReadAloud() {
    if (!supportsSpeech) {
      setTtsState("当前环境不支持听书");
      refreshTtsControls();
      return;
    }

    // 检查是否有选中文本（主窗口或 EPUB iframe）
    let hasSelection = false;
    let selectionText = "";

    // 检查主窗口
    const selection = window.getSelection();
    if (selection) {
      selectionText = selection.toString().trim();
      hasSelection = selectionText.length > 0;
    }

    // 检查 EPUB iframe
    if (!hasSelection && bookType === "epub" && epubRendition) {
      try {
        const contents = epubRendition.getContents();
        if (contents && contents.length > 0) {
          for (const content of contents) {
            const doc = content?.document;
            if (doc) {
              const iframeSelection = doc.getSelection();
              if (iframeSelection) {
                const iframeText = iframeSelection.toString().trim();
                if (iframeText.length > 0) {
                  selectionText = iframeText;
                  hasSelection = true;
                  break;
                }
              }
            }
          }
        }
      } catch (e) {
        console.error("[TTS] 检查 EPUB 选中状态失败:", e);
      }
    }

    console.log("[TTS] toggleReadAloud - 检测到选中文本:", hasSelection);
    if (hasSelection) {
      console.log("[TTS] 选中的文本:", selectionText.substring(0, 50));
    }

    // 如果正在播放或暂停，优先处理播放控制
    const isPlaying = speech.speaking && !speech.paused;
    const isPaused = speech.paused && speech.speaking;

    if (isPlaying) {
      // 播放中：如果有明确的选中文本（>= 10个字符），从新位置开始；否则暂停
      if (hasSelection && normalizeSpeakText(selectionText).length >= 3) {
        console.log("[TTS] 播放中检测到新选中文本，停止并从新位置开始");
        stopReadAloud({ silent: true, clearAnchor: true });
        await startReadAloud(null, {
          allowSavedAnchorFallback: false,
          useSelection: true,
        });
      } else {
        console.log("[TTS] 暂停播放");
        speech.pause();
        ttsIsPlaying = true;
        ttsIsPaused = true;
        setTtsState("听书已暂停");
        refreshTtsControls();
        refreshTtsControlsSoon();
      }
      return;
    }

    if (isPaused) {
      // 暂停中：如果有明确的选中文本（>= 10个字符），从新位置开始；否则继续播放
      if (hasSelection && normalizeSpeakText(selectionText).length >= 3) {
        console.log("[TTS] 暂停中检测到新选中文本，停止并从新位置开始");
        stopReadAloud({ silent: true, clearAnchor: true });
        await startReadAloud(null, {
          allowSavedAnchorFallback: false,
          useSelection: true,
        });
      } else {
        console.log("[TTS] 继续播放");
        speech.resume();
        ttsIsPlaying = true;
        ttsIsPaused = false;
        setTtsState("听书播放中");
        refreshTtsControls();
        refreshTtsControlsSoon();
      }
      return;
    }

    // 没有在播放，开始新的朗读
    if (hasSelection) {
      console.log("[TTS] 从选中位置开始朗读");
      await startReadAloud(null, {
        allowSavedAnchorFallback: false,
        useSelection: true,
      });
    } else {
      console.log("[TTS] 从当前位置/上次位置开始朗读");
      await startReadAloud(null, {
        allowSavedAnchorFallback: true,
        useSelection: false,
      });
    }
  }

  function collectSegmentsFromAnchoredNodes(root) {
    const segments = [];
    const nodes = root.querySelectorAll("[data-tts-anchor]");

    nodes.forEach((node) => {
      const anchorBase = node.dataset.ttsAnchor;
      if (!anchorBase) return;

      const text = normalizeSpeakText(node.innerText || node.textContent || "");
      if (!text) return;

      pushSegments(segments, text, anchorBase, node);
    });

    return segments;
  }

  function annotateMarkdownAnchors(root) {
    let index = 0;
    const nodes = root.querySelectorAll(
      "h1, h2, h3, h4, p, li, blockquote, pre",
    );

    nodes.forEach((node) => {
      const text = normalizeSpeakText(node.innerText || node.textContent || "");
      if (!text) return;

      node.dataset.ttsAnchor = `md:${index++}`;
    });

    if (index === 0 && root) {
      root.dataset.ttsAnchor = "md:0";
    }
  }

  function buildTextSegments() {
    const segments = collectSegmentsFromAnchoredNodes(contentRoot);
    if (segments.length > 0) {
      return segments;
    }

    const fallbackText = normalizeSpeakText(
      contentRoot.innerText || contentRoot.textContent || textContent || "",
    );
    if (!fallbackText) {
      return [];
    }

    pushSegments(segments, fallbackText, `${bookType}:0`, contentRoot);
    return segments;
  }

  function buildEpubSegments() {
    const segments = [];
    if (!epubRendition) return segments;

    const contents = epubRendition.getContents() || [];

    contents.forEach((content, contentIdx) => {
      const doc = content && content.document;
      if (!doc || !doc.body) return;

      let blockIdx = 0;
      const blocks = doc.body.querySelectorAll(
        "h1, h2, h3, h4, p, li, blockquote, pre",
      );

      blocks.forEach((node) => {
        const text = normalizeSpeakText(node.textContent || "");
        if (!text) return;

        const anchorBase = `epub:${contentIdx}:${blockIdx++}`;
        node.dataset.ttsAnchor = anchorBase;
        pushSegments(segments, text, anchorBase, node);
      });

      if (blockIdx === 0) {
        const fallbackText = normalizeSpeakText(
          doc.body.innerText || doc.body.textContent || "",
        );
        if (fallbackText) {
          pushSegments(
            segments,
            fallbackText,
            `epub:${contentIdx}:body`,
            doc.body,
          );
        }
      }
    });

    return segments;
  }

  async function buildReadAloudSegments() {
    switch (bookType) {
      case "txt":
      case "md":
        return buildTextSegments();
      case "epub":
        return buildEpubSegments();
      default:
        return [];
    }
  }

  async function renderText() {
    stopReadAloud({ silent: true });
    invalidateTtsQueue();

    if (!textContent && bookUri) {
      statusEl.textContent = "正在获取文本…";
      try {
        textContent = await fetch(bookUri).then((r) => {
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          return r.text();
        });
      } catch (e) {
        statusEl.textContent = `读取文件失败：${e?.message || e}`;
        return;
      }
    }

    if (!textContent) {
      statusEl.textContent = "无内容";
      return;
    }

    statusEl.textContent = "";
    contentRoot.innerHTML = "";
    contentRoot.className = "contentRoot textContent";

    if (bookType === "md") {
      const html = simpleMarkdown(textContent);
      contentRoot.innerHTML = html;
      annotateMarkdownAnchors(contentRoot);
    } else {
      const container = document.createElement("div");
      container.className = "txtContent";

      const blocks = textContent
        .split(/\n\s*\n+/)
        .map((line) => line.trim())
        .filter(Boolean);

      const candidates = blocks.length > 0 ? blocks : [textContent.trim()];

      candidates.forEach((block, idx) => {
        if (!block) return;
        const paragraph = document.createElement("p");
        paragraph.className = "txtParagraph";
        paragraph.dataset.ttsAnchor = `txt:${idx}`;
        paragraph.textContent = block;
        container.appendChild(paragraph);
      });

      contentRoot.appendChild(container);
    }

    applyZoomToText();
    scroller.scrollTop = progress.scrollTop || 0;
  }

  function simpleMarkdown(text) {
    let html = text
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/^### (.*)$/gm, "<h3>$1</h3>")
      .replace(/^## (.*)$/gm, "<h2>$1</h2>")
      .replace(/^# (.*)$/gm, "<h1>$1</h1>")
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/\*([^*]+)\*/g, "<em>$1</em>")
      .replace(/```([^`]+)```/gs, "<pre><code>$1</code></pre>")
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2">$1</a>')
      .replace(/\n\n/g, "</p><p>")
      .replace(/\n/g, "<br>");

    return '<div class="markdown"><p>' + html + "</p></div>";
  }

  async function renderEpub() {
    if (!bookUri) return;

    stopReadAloud({ silent: true });
    invalidateTtsQueue();

    statusEl.textContent = "正在打开 EPUB…";
    contentRoot.innerHTML = "";
    contentRoot.className = "contentRoot epubContent";

    prevChapterBtn.style.display = "inline-block";
    nextChapterBtn.style.display = "inline-block";

    try {
      const data = await fetch(bookUri).then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.arrayBuffer();
      });

      epubBook = ePub(data);

      const epubArea = document.createElement("div");
      epubArea.id = "epubArea";
      epubArea.style.width = "100%";
      epubArea.style.height = "calc(100vh - 100px)";
      contentRoot.appendChild(epubArea);

      epubRendition = epubBook.renderTo("epubArea", {
        width: "100%",
        height: "100%",
        spread: "none",
        flow: "scrolled-doc",
      });

      // 每次章节内容注入到 iframe 时，尽量把资源 URL 替换成 blob/data URL
      try {
        if (epubRendition.hooks && epubRendition.hooks.content) {
          epubRendition.hooks.content.register((contents) => {
            try {
              if (epubBook && epubBook.resources && typeof epubBook.resources.replace === "function") {
                epubBook.resources.replace(contents);
              }

              // 兜底：某些 EPUB 的资源未写入 manifest，epub.js 标准替换可能漏掉。
              // 这时章节里会直接请求 vscode-webview://.../Images/... 导致 403；尝试从 zip archive 生成 blob URL。
              const doc = contents && contents.document;
              const archive = epubBook && epubBook.archive;
              if (!doc || !archive || typeof archive.createUrl !== "function") {
                return;
              }

              const toInternalPath = (rawUrl) => {
                try {
                  if (!rawUrl) return null;
                  const value = String(rawUrl);
                  if (value.startsWith("blob:") || value.startsWith("data:")) return null;

                  // vscode-webview://<id>/Images/xxx.jpg  -> /Images/xxx.jpg
                  if (value.startsWith("vscode-webview://")) {
                    const u = new URL(value);
                    return u.pathname || null;
                  }

                  // /Images/xxx.jpg
                  if (value.startsWith("/")) return value;

                  // Images/xxx.jpg
                  return `/${value}`;
                } catch {
                  return null;
                }
              };

              // 修复图片
              const imgs = Array.from(doc.querySelectorAll("img[src]"));
              imgs.forEach((img) => {
                const src = img.getAttribute("src");
                const internal = toInternalPath(src);
                if (!internal) return;
                // archive.createUrl 返回 Promise
                Promise.resolve(archive.createUrl(internal))
                  .then((blobUrl) => {
                    if (typeof blobUrl === "string" && blobUrl.startsWith("blob:")) {
                      img.setAttribute("src", blobUrl);
                    }
                  })
                  .catch(() => {});
              });

              // 修复 stylesheet link（少数书会把 css 放到 manifest 外）
              const links = Array.from(
                doc.querySelectorAll('link[rel~="stylesheet"][href]'),
              );
              links.forEach((link) => {
                const href = link.getAttribute("href");
                const internal = toInternalPath(href);
                if (!internal) return;
                Promise.resolve(archive.createUrl(internal))
                  .then((blobUrl) => {
                    if (typeof blobUrl === "string" && blobUrl.startsWith("blob:")) {
                      link.setAttribute("href", blobUrl);
                    }
                  })
                  .catch(() => {});
              });
            } catch (e) {
              console.warn("[EPUB] resources.replace 失败（可忽略）:", e);
            }
          });
        }
      } catch (e) {
        console.warn("[EPUB] hooks.content.register 失败（可忽略）:", e);
      }

      epubRendition.on("rendered", () => {
        applyEpubThemeOverrides();
      });

      applyEpubTheme();

      if (progress.epubCfi) {
        await epubRendition.display(progress.epubCfi);
      } else {
        await epubRendition.display();
      }

      epubRendition.on("relocated", (location) => {
        if (location && location.start && location.start.cfi) {
          progress.epubCfi = location.start.cfi;
          scheduleSave();
        }

        if (ttsPendingEpubContinuation && ttsIsPlaying) {
          continueEpubAfterNavigation(ttsRunId);
        }
      });

      statusEl.textContent = "";
    } catch (e) {
      statusEl.textContent = `加载 EPUB 失败：${e?.message || e}`;
      console.error("EPUB 加载错误:", e);
    }
  }

  function applyEpubTheme() {
    if (!epubRendition) return;

    const themes = {
      light: { body: { color: "#000", background: "#fff" } },
      dark: { body: { color: "#e0e0e0", background: "#1e1e1e" } },
      sepia: { body: { color: "#5b4636", background: "#f4ecd8" } },
    };

    epubRendition.themes.register("light", themes.light);
    epubRendition.themes.register("dark", themes.dark);
    epubRendition.themes.register("sepia", themes.sepia);
    epubRendition.themes.select(progress.theme);
    epubRendition.themes.fontSize(`${progress.zoom * 100}%`);
    applyEpubThemeOverrides();
  }

  function getEpubThemeColors() {
    switch (progress.theme) {
      case "dark":
        return { text: "#e0e0e0", bg: "#1e1e1e", link: "#8ab4ff" };
      case "sepia":
        return { text: "#5b4636", bg: "#f4ecd8", link: "#8b5e34" };
      case "light":
      default:
        return { text: "#1f1f1f", bg: "#ffffff", link: "#0a59c3" };
    }
  }

  function applyEpubThemeOverrides() {
    if (!epubRendition) return;

    const colors = getEpubThemeColors();
    const styleText = `
html, body {
  color: ${colors.text} !important;
  background: ${colors.bg} !important;
}
body *:not(img):not(svg):not(video):not(canvas) {
  color: ${colors.text} !important;
  background-color: transparent !important;
}
a, a * {
  color: ${colors.link} !important;
}
svg text, text {
  fill: ${colors.text} !important;
}
`;

    const contents = epubRendition.getContents() || [];
    contents.forEach((content) => {
      const doc = content && content.document;
      if (!doc) return;

      const head =
        doc.head || doc.getElementsByTagName("head")[0] || doc.documentElement;
      if (!head) return;

      let styleEl = doc.getElementById("vs-reader-theme-override");
      if (!styleEl) {
        styleEl = doc.createElement("style");
        styleEl.id = "vs-reader-theme-override";
        head.appendChild(styleEl);
      }
      styleEl.textContent = styleText;
    });
  }

  async function render() {
    try {
      switch (bookType) {
        case "txt":
        case "md":
          await renderText();
          break;
        case "epub":
          await renderEpub();
          break;
        default:
          statusEl.textContent = "不支持的格式";
      }
    } catch (e) {
      statusEl.textContent = `加载失败：${e?.message || e}`;
    }
  }

  zoomOutBtn.addEventListener("click", async () => {
    setZoom(progress.zoom - 0.1);
    scheduleSave();

    if (bookType === "txt" || bookType === "md") {
      applyZoomToText();
    } else if (bookType === "epub" && epubRendition) {
      epubRendition.themes.fontSize(`${progress.zoom * 100}%`);
    }
  });

  zoomInBtn.addEventListener("click", async () => {
    setZoom(progress.zoom + 0.1);
    scheduleSave();

    if (bookType === "txt" || bookType === "md") {
      applyZoomToText();
    } else if (bookType === "epub" && epubRendition) {
      epubRendition.themes.fontSize(`${progress.zoom * 100}%`);
    }
  });

  themeSelect.addEventListener("change", () => {
    progress.theme = themeSelect.value;
    setTheme(progress.theme);
    scheduleSave();

    if (bookType === "epub" && epubRendition) {
      applyEpubTheme();
    }
  });

  prevChapterBtn.addEventListener("click", () => {
    if (epubRendition) {
      clearTtsAnchorForManualNavigation();
      epubRendition.prev();
    }
  });

  nextChapterBtn.addEventListener("click", () => {
    if (epubRendition) {
      clearTtsAnchorForManualNavigation();
      epubRendition.next();
    }
  });

  ttsPlayPauseBtn.addEventListener("click", () => {
    void toggleReadAloud();
  });

  ttsRateSelect.addEventListener("change", () => {
    progress.ttsRate = clampTtsRate(Number(ttsRateSelect.value));
    scheduleSave();

    if (
      supportsSpeech &&
      speech &&
      (speech.speaking || speech.paused || ttsIsPlaying)
    ) {
      void restartReadAloudFromCurrentAnchor();
    }
  });

  ttsVoiceSelect.addEventListener("change", () => {
    progress.ttsVoiceUri = ttsVoiceSelect.value || null;
    loadVoices();
    scheduleSave();

    if (
      supportsSpeech &&
      speech &&
      (speech.speaking || speech.paused || ttsIsPlaying)
    ) {
      void restartReadAloudFromCurrentAnchor();
    }
  });

  ttsAutoScrollInput.addEventListener("change", () => {
    progress.ttsAutoScroll = Boolean(ttsAutoScrollInput.checked);
    scheduleSave();
  });

  scroller.addEventListener("scroll", () => scheduleSave(), { passive: true });

  function toggleToc() {
    tocPanel.classList.toggle("hidden");
  }

  function closeToc() {
    tocPanel.classList.add("hidden");
  }

  function clearTtsAnchorForManualNavigation() {
    const hasActiveSpeech =
      supportsSpeech &&
      (speech.speaking || speech.paused || ttsIsPlaying || ttsIsPaused);
    stopReadAloud({ silent: true, clearAnchor: true });
    invalidateTtsQueue();
    progress.ttsLastAnchor = null;
    if (hasActiveSpeech) {
      setTtsState("已跳转新位置，点击🎧开始");
    }
    scheduleSave();
  }

  function renderToc() {
    tocList.innerHTML = "";
    if (tableOfContents.length === 0) {
      tocList.innerHTML =
        '<div style="padding: 16px; opacity: 0.6;">无目录</div>';
      return;
    }

    tableOfContents.forEach((item, index) => {
      const btn = document.createElement("button");
      btn.className = `tocItem level-${Math.min(item.level, 3)}`;
      btn.textContent = item.label;
      btn.onclick = () => {
        navigateToTocItem(index);
      };
      tocList.appendChild(btn);
    });
  }

  async function navigateToTocItem(index) {
    const item = tableOfContents[index];
    if (!item) return;

    clearTtsAnchorForManualNavigation();
    closeToc();

    if (bookType === "epub" && epubRendition) {
      let href = item.href;
      const hasAnchor = href.includes("#");
      const anchor = hasAnchor ? href.split("#")[1] : null;
      const baseHref = hasAnchor ? href.split("#")[0] : href;

      const scrollToAnchor = async () => {
        if (!anchor) return;
        await new Promise((resolve) => setTimeout(resolve, 300));
        try {
          const contents = epubRendition.getContents();
          if (contents && contents.length > 0) {
            const doc = contents[0].document;
            if (doc) {
              let el = doc.getElementById(anchor);
              if (!el) {
                el = doc.querySelector(`[name="${anchor}"]`);
              }
              if (!el) {
                el = doc.querySelector(`a[href*="#${anchor}"]`);
              }
              if (el) {
                el.scrollIntoView({ behavior: "smooth", block: "start" });
              }
            }
          }
        } catch (_e) {
          // ignore
        }
      };

      try {
        await epubRendition.display(href);
        if (hasAnchor) await scrollToAnchor();
        return;
      } catch (_err1) {
        // continue
      }

      if (hasAnchor) {
        try {
          await epubRendition.display(baseHref);
          await scrollToAnchor();
          closeToc();
          return;
        } catch (_err2) {
          // continue
        }
      }

      try {
        const spine = epubBook.spine;
        if (spine && spine.spineItems) {
          for (let i = 0; i < spine.spineItems.length; i++) {
            const spineItem = spine.spineItems[i];
            const spineHref = spineItem.href;
            const cleanBase = baseHref.replace(/^.*\//, "");
            const cleanSpine = spineHref.replace(/^.*\//, "");

            if (
              cleanBase === cleanSpine ||
              baseHref.includes(spineHref) ||
              spineHref.includes(cleanBase)
            ) {
              await epubRendition.display(spineItem.href);
              if (hasAnchor) await scrollToAnchor();
              return;
            }
          }
        }
      } catch (_err3) {
        // continue
      }

      if (item.cfi) {
        try {
          await epubRendition.display(item.cfi);
          closeToc();
          return;
        } catch (_err4) {
          // continue
        }
      }

      return;
    }

    closeToc();
  }

  async function loadToc() {
    tableOfContents = [];

    if (bookType === "epub" && epubBook) {
      try {
        const nav = await epubBook.loaded.navigation;
        if (nav && nav.toc) {
          function flattenToc(items, level = 1) {
            items.forEach((item) => {
              tableOfContents.push({
                label: item.label ? item.label.trim() : "未命名章节",
                href: item.href || "",
                id: item.id || "",
                cfi: item.cfi || "",
                level,
              });
              if (item.subitems && item.subitems.length > 0) {
                flattenToc(item.subitems, level + 1);
              }
            });
          }

          flattenToc(nav.toc);
        }
      } catch (e) {
        console.error("加载目录失败:", e);
      }
    }

    renderToc();
  }

  tocBtn.addEventListener("click", toggleToc);
  tocClose.addEventListener("click", closeToc);

  const PAGE_SCROLL_AMOUNT = window.innerHeight * 0.8;

  function pageUp() {
    if (bookType === "epub" && epubRendition) {
      epubRendition.prev();
    } else {
      scroller.scrollBy({ top: -PAGE_SCROLL_AMOUNT, behavior: "smooth" });
    }
    scheduleSave();
  }

  function pageDown() {
    if (bookType === "epub" && epubRendition) {
      epubRendition.next();
    } else {
      scroller.scrollBy({ top: PAGE_SCROLL_AMOUNT, behavior: "smooth" });
    }
    scheduleSave();
  }

  document.addEventListener("keydown", (e) => {
    const targetTag = e.target && e.target.tagName;
    if (
      targetTag === "INPUT" ||
      targetTag === "SELECT" ||
      targetTag === "TEXTAREA"
    ) {
      return;
    }

    const key = (e.key || "").toLowerCase();
    const withPrimary = e.ctrlKey || e.metaKey;

    if (withPrimary && e.shiftKey && key === "l") {
      e.preventDefault();
      void toggleReadAloud();
      return;
    }

    if (withPrimary && e.shiftKey && key === "k") {
      e.preventDefault();
      stopReadAloud();
      return;
    }

    if (key === "arrowdown" && e.altKey && !withPrimary) {
      e.preventDefault();
      if (!ttsSegments || ttsSegments.length === 0) return;
      // 跳到下一段继续朗读
      const curAnchorBase = ttsSegments[ttsCurrentIndex]?.anchorBase;
      let nextIdx = -1;
      for (let i = ttsCurrentIndex + 1; i < ttsSegments.length; i++) {
        if (ttsSegments[i].anchorBase !== curAnchorBase) {
          nextIdx = i;
          break;
        }
      }
      if (nextIdx === -1) {
        setTtsState("已经是最后一段了");
        refreshTtsControlsSoon();
        return;
      }
      const nextAnchor = ttsSegments[nextIdx].anchorBase;
      console.log("[TTS] Alt+Down 跳转到下一段，锚点:", nextAnchor);
      stopReadAloud({ silent: true, clearAnchor: false });
      invalidateTtsQueue();
      progress.ttsLastAnchor = nextAnchor;
      void startReadAloud(nextAnchor, { allowSavedAnchorFallback: true });
      return;
    }

    switch (e.key) {
      case "ArrowLeft":
      case "PageUp":
        e.preventDefault();
        pageUp();
        break;
      case "ArrowRight":
      case "PageDown":
      case " ":
        e.preventDefault();
        pageDown();
        break;
      case "Home":
        e.preventDefault();
        scroller.scrollTo({ top: 0, behavior: "smooth" });
        break;
      case "End":
        e.preventDefault();
        scroller.scrollTo({ top: scroller.scrollHeight, behavior: "smooth" });
        break;
      case "Escape":
        closeToc();
        break;
      default:
        break;
    }
  });

  scroller.addEventListener("click", (e) => {
    if (e.target.tagName === "A" || e.target.tagName === "BUTTON") return;

    // 如果有文本被选中，不触发翻页
    const selection = window.getSelection();
    if (selection && selection.toString().trim().length > 0) {
      return;
    }

    const rect = scroller.getBoundingClientRect();
    const clickX = e.clientX - rect.left;

    if (clickX < rect.width * 0.3) {
      pageUp();
    } else if (clickX > rect.width * 0.7) {
      pageDown();
    }
  });

  // 双击段落 → 从此段开始朗读
  scroller.addEventListener("dblclick", async (e) => {
    // 找到最近的有 data-tts-anchor 的元素
    let target = e.target;

    // EPUB 模式下，点在 iframe 内时 target 是 iframe 的 document
    if (bookType === "epub" && epubRendition) {
      const contents = epubRendition.getContents();
      if (contents && contents.length > 0) {
        for (const content of contents) {
          const doc = content?.document;
          if (doc && (doc === target.ownerDocument || doc.body?.contains(target))) {
            // 在 EPUB iframe 内查找 data-tts-anchor
            let el = target.closest?.("[data-tts-anchor]");
            if (!el) {
              // 手动向上遍历
              el = target;
              while (el && el !== doc.body) {
                if (el.dataset?.ttsAnchor) break;
                el = el.parentElement;
              }
              if (!el || !el.dataset?.ttsAnchor) el = null;
            }
            if (el) {
              target = el;
            }
            break;
          }
        }
      }
    } else {
      // 普通文本模式，在 scroller 内查找
      let el = target.closest?.("[data-tts-anchor]");
      if (!el) {
        el = target;
        while (el && el !== scroller) {
          if (el.dataset?.ttsAnchor) break;
          el = el.parentElement;
        }
        if (!el || !el.dataset?.ttsAnchor) el = null;
      }
      if (el) {
        target = el;
      }
    }

    const anchor = target?.dataset?.ttsAnchor;
    if (!anchor) return;

    console.log("[TTS] 双击段落，锚点:", anchor);
    e.preventDefault();

    stopReadAloud({ silent: true, clearAnchor: false });
    invalidateTtsQueue();
    progress.ttsLastAnchor = anchor;
    await startReadAloud(anchor, { allowSavedAnchorFallback: true });
  });

  window.addEventListener("message", async (event) => {
    const msg = event.data;
    if (!msg || typeof msg !== "object") return;

    if (msg.type === "reader:init") {
      stopReadAloud({ silent: true, clearAnchor: false });

      bookUri = msg.bookUri;
      bookType = msg.bookType || "txt";
      textContent = msg.textContent || null;
      progress = normalizeProgress(msg.progress);

      setZoom(progress.zoom || 1);
      setTheme(progress.theme || "light");

      prevChapterBtn.style.display = "inline-block";
      nextChapterBtn.style.display = "inline-block";

      await render();
      await loadToc();

      refreshTtsControls();
      scheduleSave();

      scroller.focus();
    }

    if (msg.type === "edgeTTS:audio") {
      console.log("[EDGE-TTS] Received audio data, len:", (msg.data||"").length);
      edgeTtsPlayAudio(msg.data, msg.text);
    }
  });

  if (supportsSpeech) {
    loadVoices();
    startVoicePolling();
    if (typeof speech.onvoiceschanged !== "undefined") {
      speech.onvoiceschanged = () => {
        loadVoices();
        startVoicePolling();
      };
    }
  } else {
    updateVoiceOptions();
  }

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      if (bookType === "epub" && epubRendition) {
        setTimeout(() => {
          try {
            epubRendition.display(progress.epubCfi || undefined).then(() => {
              applyEpubThemeOverrides();
            });
          } catch (e) {
            console.error("EPUB visibility restore error:", e);
          }
        }, 80);
      }

      // 页面重新可见时，若 TTS 应处于播放状态但已被浏览器暂停/停止，尝试恢复
      if (ttsIsPlaying && !ttsIsPaused && supportsSpeech && speech) {
        if (!speech.speaking) {
          // 后台期间 TTS 被停止，从当前锚点重新播放
          setTimeout(() => {
            if (ttsIsPlaying && !ttsIsPaused && !speech.speaking) {
              void restartReadAloudFromCurrentAnchor();
            }
          }, 700);
        } else {
          // 后台期间被暂停，恢复播放
          speech.resume();
        }
      }
    } else {
      // 页面变为不可见：主动 resume() 防止 Chrome 暂停合成计时器
      if (supportsSpeech && speech && speech.speaking && !speech.paused) {
        speech.resume();
      }
    }
  });

  refreshTtsControls();
  vscode.postMessage({ type: "reader:ready" });
})();
