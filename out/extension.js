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
exports.activate = activate;
exports.deactivate = deactivate;
const vscode = __importStar(require("vscode"));
const readerPanel_1 = require("./readerPanel");
function activate(context) {
    console.log("[Reader] Extension activated");

    // 命令：打开文件选择对话框
    const openBookDisposable = vscode.commands.registerCommand("reader.openBook", async () => {
        console.log("[Reader] Executing reader.openBook command");
        const picked = await vscode.window.showOpenDialog({
            canSelectMany: false,
            openLabel: "打开",
            filters: {
                电子书: ["epub", "txt", "md"],
            },
        });
        if (!picked || picked.length === 0) {
            return;
        }
        readerPanel_1.ReaderPanel.createOrShow(context.extensionUri, context, picked[0]);
    });
    context.subscriptions.push(openBookDisposable);

    // 命令：用 VS Reader 打开指定文件（供右键菜单调用）
    const openFileDisposable = vscode.commands.registerCommand("reader.openBookWithFile", async (resource) => {
        let uri = resource;
        // 如果是从 context menu 调用，resource 是 URI；否则尝试获取选中的资源
        if (!uri || !(uri instanceof vscode.Uri)) {
            const activeEditor = vscode.window.activeTextEditor;
            if (activeEditor) {
                uri = activeEditor.document.uri;
            }
        }
        if (!uri) {
            console.warn("[Reader] No file URI available");
            return;
        }
        console.log("[Reader] Opening file via context menu:", uri.fsPath);
        readerPanel_1.ReaderPanel.createOrShow(context.extensionUri, context, uri);
    });
    context.subscriptions.push(openFileDisposable);
}
function deactivate() { }
//# sourceMappingURL=extension.js.map