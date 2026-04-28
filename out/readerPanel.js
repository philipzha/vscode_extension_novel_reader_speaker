"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.ReaderPanel = void 0;
const path = __importStar(require("path"));
const vscode = __importStar(require("vscode"));
const getNonce_1 = require("./getNonce");
const DEFAULT_PROGRESS = {
    scrollTop: 0,
    zoom: 1,
    theme: "light",
    ttsRate: 1,
    ttsAutoScroll: true,
};
function progressKeyForUri(uri) {
    return `reader.progress:${uri.toString()}`;
}
function getBookType(filePath) {
    const ext = path.extname(filePath).toLowerCase();
    switch (ext) {
        case ".epub":
            return "epub";
        case ".txt":
            return "txt";
        case ".md":
            return "md";
        default:
            return "txt";
    }
}
class ReaderPanel {
    static createOrShow(extensionUri, context, bookUri) {
        const column = vscode.window.activeTextEditor?.viewColumn;
        const key = bookUri.toString();
        if (ReaderPanel.panels.has(key)) {
            ReaderPanel.panels.get(key)?.panel.reveal(column);
            return;
        }
        const panel = vscode.window.createWebviewPanel("reader-v2", `Reader: ${path.basename(bookUri.fsPath)}`, column ?? vscode.ViewColumn.One, {
            enableScripts: true,
            retainContextWhenHidden: true,
            enableFindWidget: true, // Enables Ctrl/Cmd+F in Webview
            localResourceRoots: [
                vscode.Uri.joinPath(extensionUri, "media"),
                vscode.Uri.joinPath(bookUri, ".."),
            ],
        });
        const readerPanel = new ReaderPanel(panel, extensionUri, context, bookUri);
        ReaderPanel.panels.set(key, readerPanel);
    }
    constructor(panel, extensionUri, context, bookUri) {
        this.disposables = [];
        this.panel = panel;
        this.extensionUri = extensionUri;
        this.context = context;
        this.bookUri = bookUri;
        this.panel.onDidDispose(() => this.dispose(), null, this.disposables);
        this.panel.webview.onDidReceiveMessage((msg) => this.onMessage(msg), null, this.disposables);
        this.render();
    }
    getStoredProgress() {
        return this.context.globalState.get(progressKeyForUri(this.bookUri), DEFAULT_PROGRESS);
    }
    async storeProgress(progress) {
        await this.context.globalState.update(progressKeyForUri(this.bookUri), progress);
    }
    async onMessage(message) {
        switch (message?.type) {
            case "edgeTTS:speak": {
                // 杀掉上一个进程，避免并发
                if (this._edgeTtsProcess) {
                    this._edgeTtsProcess.kill();
                    this._edgeTtsProcess = null;
                }
                this._edgeTtsGen = (this._edgeTtsGen || 0) + 1;
                const gen = this._edgeTtsGen;

                const cp = require("child_process");
                const path = require("path");
                const fs = require("fs");
                const os = require("os");
                const pyScript = path.join(this.context.extensionPath, "media", "sapi5_tts_helper.py");
                const text = message.text || "";
                // 前端 rate: 0.75 / 1 / 1.25 / 1.5 → SAPI5: -10 ~ 10
                const rateFloat = message.rate || 1;
                const sapiRate = Math.max(-10, Math.min(10, Math.round((rateFloat - 1) * 12)));
                // 语音名: "zh-CN-XiaoxiaoNeural" → "Xiaoxiao"
                const voice = (message.voice || "").replace(/^zh-CN-/, '').replace(/Neural$/, '') || "Xiaoxiao";
                console.log("[SAPI5] backend speak, text len:", text.length, "voice:", voice, "sapiRate:", sapiRate);
                const tmpFile = path.join(os.tmpdir(), "vsreader_sapi_" + Date.now() + "_" + Math.random().toString(36).slice(2, 8) + ".txt");
                try {
                    fs.writeFileSync(tmpFile, text, "utf-8");
                } catch (e) {
                    console.error("[SAPI5] Failed to write temp file:", e);
                    return;
                }
                const pythonCmds = ["python", "python3", "py"];
                const self = this;
                let childProcess = null;
                self._edgeTtsProcess = { kill: () => { if (childProcess) { try { childProcess.kill(); } catch(_) {} } } };
                function tryPython(cmdIndex) {
                    if (cmdIndex >= pythonCmds.length) {
                        console.error("[SAPI5] All python commands failed");
                        try { fs.unlinkSync(tmpFile); } catch(_) {}
                        self._edgeTtsProcess = null;
                        return;
                    }
                    const pythonCmd = pythonCmds[cmdIndex];
                    childProcess = cp.exec(`"${pythonCmd}" "${pyScript}" --input-file "${tmpFile}" --voice "${voice}" --rate ${sapiRate}`,
                        { maxBuffer: 1024 * 1024 * 10, windowsHide: true },
                        (err, stdout, stderr) => {
                            // generation 过期则丢弃（被 cancel 或新 speak 覆盖）
                            if (gen !== self._edgeTtsGen) {
                                // 已经过期，不重试
                                if (err) console.log("[SAPI5] stale backend error, ignoring");
                                return;
                            }
                            if (err) {
                                console.warn("[SAPI5] cmd", pythonCmd, "failed:", err.message.substring(0,80));
                                childProcess = null;
                                tryPython(cmdIndex + 1);
                                return;
                            }
                            self._edgeTtsProcess = null;
                            childProcess = null;
                            try { fs.unlinkSync(tmpFile); } catch(_) {}
                            const dataMatch = stdout.match(/DATA:(.*)/);
                            if (dataMatch && dataMatch[1]) {
                                console.log("[SAPI5] Got audio data, base64 length:", dataMatch[1].trim().length);
                                self.panel.webview.postMessage({
                                    type: "edgeTTS:audio",
                                    text: message.text,
                                    data: dataMatch[1].trim()
                                });
                            } else {
                                console.warn("[SAPI5] No DATA: found in stdout");
                            }
                        });
                }
                tryPython(0);
                return;
            }
            case "edgeTTS:cancel": {
                this._edgeTtsGen = (this._edgeTtsGen || 0) + 1;
                if (this._edgeTtsProcess) {
                    console.log("[SAPI5] killing process");
                    this._edgeTtsProcess.kill();
                    this._edgeTtsProcess = null;
                }
                return;
            }
            case "reader:ready": {
                const progress = this.getStoredProgress();
                const bookType = getBookType(this.bookUri.fsPath);
                this.panel.webview.postMessage({
                    type: "reader:init",
                    bookUri: this.panel.webview.asWebviewUri(this.bookUri).toString(),
                    bookType,
                    progress,
                });
                return;
            }
            case "reader:saveProgress": {
                const progress = {
                    scrollTop: Number(message?.progress?.scrollTop ?? 0),
                    zoom: Number(message?.progress?.zoom ?? 1),
                    theme: (message?.progress?.theme ?? "light"),
                    epubCfi: message?.progress?.epubCfi || undefined,
                    ttsRate: Number(message?.progress?.ttsRate ?? 1),
                    ttsVoiceUri: message?.progress?.ttsVoiceUri || undefined,
                    ttsAutoScroll: Boolean(message?.progress?.ttsAutoScroll ?? true),
                    ttsLastAnchor: message?.progress?.ttsLastAnchor || undefined,
                };
                await this.storeProgress(progress);
                return;
            }
            default:
                return;
        }
    }
    render() {
        const webview = this.panel.webview;
        const nonce = (0, getNonce_1.getNonce)();
        const t = Date.now();
        const scriptUri = webview
            .asWebviewUri(vscode.Uri.joinPath(this.extensionUri, "media", "reader.js"))
            .with({ query: `t=${t}` });
        const styleUri = webview
            .asWebviewUri(vscode.Uri.joinPath(this.extensionUri, "media", "reader.css"))
            .with({ query: `t=${t}` });
        const jszipUri = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, "media", "jszip.min.js"));
        const epubJsUri = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, "media", "epub.min.js"));
        const csp = [
            `default-src 'none';`,
            `img-src ${webview.cspSource} blob: data:;`,
            `style-src ${webview.cspSource} 'unsafe-inline' blob: data:;`,
            `script-src 'nonce-${nonce}' ${webview.cspSource};`,
            `font-src ${webview.cspSource} data: blob:;`,
            `connect-src ${webview.cspSource} blob:;`,
            `media-src blob: data:;`,
            `frame-src blob:;`,
        ].join(" ");
        this.panel.webview.html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
	<meta charset="UTF-8" />
	<meta http-equiv="Content-Security-Policy" content="${csp}" />
	<meta name="viewport" content="width=device-width, initial-scale=1.0" />
	<link href="${styleUri}" rel="stylesheet" />
	<title>Reader</title>
</head>
<body>
		<div class="toolbar">
			<button class="btn" id="tocBtn" title="目录">☰</button>
			<button class="btn" id="zoomOut" title="缩小">-</button>
			<span class="label" id="zoomLabel">100%</span>
			<button class="btn" id="zoomIn" title="放大">+</button>
			<div class="spacer"></div>
				<button class="btn" id="prevChapter" title="上一章 (←)">◀</button>
				<button class="btn" id="nextChapter" title="下一章 (→)">▶</button>
				<button class="btn" id="ttsPlayPause" title="听书 播放/暂停 (Ctrl/Cmd+Shift+L)">🎧</button>
				<select id="ttsRate" class="select ttsRateSelect" title="语速">
				<option value="0.75">0.75x</option>
				<option value="1" selected>1.0x</option>
				<option value="1.25">1.25x</option>
				<option value="1.5">1.5x</option>
			</select>
			<select id="ttsVoice" class="select ttsVoiceSelect" title="语音"></select>
				<label class="checkboxLabel" title="朗读时自动滚动">
					<input type="checkbox" id="ttsAutoScroll" checked />
					自动滚动
				</label>
				<select id="themeSelect" class="select" title="主题">
					<option value="light">浅色</option>
					<option value="dark">深色</option>
					<option value="sepia">护眼</option>
			</select>
	</div>

	<div id="tocPanel" class="tocPanel hidden">
		<div class="tocHeader">
			<span>目录</span>
			<button class="btn" id="tocClose">×</button>
		</div>
		<div id="tocList" class="tocList"></div>
	</div>

	<div id="scroller" class="scroller" tabindex="0">
		<div id="status" class="status">正在加载…</div>
		<div id="contentRoot" class="contentRoot" aria-label="Book reader"></div>
	</div>

	<script nonce="${nonce}" src="${jszipUri}"></script>
	<script nonce="${nonce}" src="${epubJsUri}"></script>
	<script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
    }
    dispose() {
        const key = this.bookUri.toString();
        ReaderPanel.panels.delete(key);
        this.panel.dispose();
        while (this.disposables.length) {
            const disposable = this.disposables.pop();
            if (disposable) {
                disposable.dispose();
            }
        }
    }
}
exports.ReaderPanel = ReaderPanel;
ReaderPanel.panels = new Map();
//# sourceMappingURL=readerPanel.js.map