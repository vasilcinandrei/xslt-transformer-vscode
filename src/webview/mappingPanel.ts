import * as path from 'path';
import { randomBytes } from 'crypto';
import * as vscode from 'vscode';
import { TraceEntry, OutputElement } from '../tracing/xsltTracer';
import { ValidationIssue } from '../validation/types';
import { readXmlFile } from '../utils/xmlText';

/** Output lines beyond this are not shown (the page would become unusable) */
const MAX_OUTPUT_LINES = 50_000;

export interface MappingData {
    /** Main stylesheet first, then local includes/imports */
    stylesheetFiles: string[];
    outputXml: string;
    traceEntries: TraceEntry[];
    outputElements: OutputElement[];
    validationIssues: ValidationIssue[];
    /** Shown instead of the hint when there are no traces */
    traceNote?: string;
}

/**
 * For each output line, the stylesheet location of the element on it (or of
 * the element it sits in): [fileIndex, line], or null.
 */
export function lineConnections(data: MappingData, lineCount: number): ([number, number] | null)[] {
    const fileIndex = new Map(data.stylesheetFiles.map((f, i) => [f, i]));
    const byLine: ([number, number] | null)[] = new Array(lineCount + 1).fill(null);
    const traceOf = (k: number): TraceEntry | undefined => {
        for (; k >= 0; k = data.outputElements[k].parent) {
            const t = data.outputElements[k].trace;
            if (t !== undefined) {
                return data.traceEntries[t];
            }
        }
        return undefined;
    };
    data.outputElements.forEach((e, k) => {
        const t = traceOf(k);
        const f = t && fileIndex.get(t.sourceFile);
        if (t && f !== undefined) {
            for (let l = e.startLine; l <= e.endLine && l <= lineCount; l++) {
                byLine[l] = [f, t.sourceLine];
            }
        }
    });
    // Lines with only text or end tags belong to the element before them
    for (let l = 1; l <= lineCount; l++) {
        if (!byLine[l]) {
            byLine[l] = byLine[l - 1];
        }
    }
    return byLine;
}

/**
 * Side-by-side view: stylesheet on the left, transform output on the right.
 * Clicking an output line highlights the XSLT line that produced it and vice
 * versa; double-clicking opens the location in the editor.
 */
export class MappingPanel {
    public static readonly viewType = 'xsltMapping';
    private static currentPanel: MappingPanel | undefined;

    private readonly panel: vscode.WebviewPanel;
    private disposables: vscode.Disposable[] = [];

    static createOrShow(data: MappingData): MappingPanel {
        const column = vscode.ViewColumn.Beside;
        if (MappingPanel.currentPanel) {
            MappingPanel.currentPanel.update(data);
            MappingPanel.currentPanel.panel.reveal(column);
            return MappingPanel.currentPanel;
        }
        const panel = vscode.window.createWebviewPanel(
            MappingPanel.viewType,
            'XSLT → Output Mapping',
            column,
            { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [] }
        );
        MappingPanel.currentPanel = new MappingPanel(panel, data);
        return MappingPanel.currentPanel;
    }

    private constructor(panel: vscode.WebviewPanel, data: MappingData) {
        this.panel = panel;
        this.update(data);
        this.panel.onDidDispose(() => this.dispose(), null, this.disposables);
        this.panel.webview.onDidReceiveMessage(msg => this.onMessage(msg), null, this.disposables);
    }

    /** Selects the first error line in the output, as a click would (used by the demo recordings). */
    static selectFirstProblem(): void {
        void MappingPanel.currentPanel?.panel.webview.postMessage({ type: 'selectFirstProblem' });
    }

    update(data: MappingData): void {
        this.panel.webview.html = this.getHtml(data);
    }

    private async onMessage(msg: { type: string; file?: string; line?: number }): Promise<void> {
        if (msg.type === 'open' && msg.file && typeof msg.line === 'number') {
            const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(msg.file));
            const pos = new vscode.Position(Math.max(0, msg.line - 1), 0);
            await vscode.window.showTextDocument(doc, {
                viewColumn: vscode.ViewColumn.One,
                selection: new vscode.Range(pos, pos),
            });
        }
    }

    dispose(): void {
        MappingPanel.currentPanel = undefined;
        this.panel.dispose();
        for (const d of this.disposables) {
            d.dispose();
        }
        this.disposables = [];
    }

    private getHtml(data: MappingData): string {
        const nonce = randomBytes(16).toString('base64');
        const errorLines = new Set(
            data.validationIssues
                .filter(i => i.severity === vscode.DiagnosticSeverity.Error)
                .map(i => i.line)
        );

        const filePanes = data.stylesheetFiles.map((file, idx) => {
            let content = '';
            try {
                content = readXmlFile(file);
            } catch {
                content = `(cannot read ${file})`;
            }
            const lines = escapeHtml(content).split(/\r?\n/).map((line, i) =>
                `<div class="line" data-line="${i + 1}"><span class="line-num">${i + 1}</span>${line || '&nbsp;'}</div>`
            ).join('\n');
            return `<div class="file" data-file="${idx}"${idx === 0 ? '' : ' hidden'}>${lines}</div>`;
        }).join('\n');

        const fileOptions = data.stylesheetFiles.map((file, idx) =>
            `<option value="${idx}">${escapeHtml(path.basename(file))}</option>`
        ).join('');

        const allLines = data.outputXml.split(/\r?\n/);
        const shownLines = allLines.slice(0, MAX_OUTPUT_LINES);
        const outputHtml = shownLines.map((line, i) => {
            const lineNum = i + 1;
            const errorClass = errorLines.has(lineNum) ? ' error-line' : '';
            return `<div class="line${errorClass}" data-line="${lineNum}"><span class="line-num">${lineNum}</span>${escapeHtml(line) || '&nbsp;'}</div>`;
        }).join('\n') + (allLines.length > MAX_OUTPUT_LINES
            ? `<div class="notice">Only the first ${MAX_OUTPUT_LINES.toLocaleString()} of ${allLines.length.toLocaleString()} lines are shown.</div>`
            : '');

        const byLine = lineConnections(data, shownLines.length);
        const payload = JSON.stringify({ byLine, files: data.stylesheetFiles }).replace(/</g, '\\u003c');
        const hint = data.traceNote
            ? `<span class="hint warn">${escapeHtml(data.traceNote)}</span>`
            : '<span class="hint">click to map · double-click to open</span>';

        return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<style>
* { margin: 0; padding: 0; box-sizing: border-box; }
body {
    font-family: var(--vscode-editor-font-family, monospace);
    font-size: var(--vscode-editor-font-size, 13px);
    background: var(--vscode-editor-background);
    color: var(--vscode-editor-foreground);
    height: 100vh;
}
.container { display: flex; width: 100%; height: 100%; }
.pane { flex: 1; overflow: auto; border-right: 1px solid var(--vscode-panel-border); }
.pane:last-of-type { border-right: none; }
.pane-header {
    display: flex; gap: 8px; align-items: center;
    font-family: var(--vscode-font-family); font-weight: 600;
    padding: 4px 8px;
    background: var(--vscode-sideBarSectionHeader-background, var(--vscode-editor-background));
    border-bottom: 1px solid var(--vscode-panel-border);
    position: sticky; top: 0; z-index: 10;
}
.pane-header .hint { font-weight: normal; opacity: 0.7; font-size: 0.9em; }
select {
    background: var(--vscode-dropdown-background); color: var(--vscode-dropdown-foreground);
    border: 1px solid var(--vscode-dropdown-border); font: inherit;
}
.line { white-space: pre; padding: 0 4px; line-height: 1.5; cursor: pointer; }
.line:hover { background: var(--vscode-list-hoverBackground); }
.line.highlight { background: var(--vscode-editor-findMatchHighlightBackground); }
.line.error-line { border-left: 3px solid var(--vscode-editorError-foreground); }
.notice { padding: 8px; font-family: var(--vscode-font-family); opacity: 0.8; }
.hint.warn { color: var(--vscode-editorWarning-foreground); white-space: normal; }
.line-num {
    display: inline-block; width: 44px; text-align: right; margin-right: 12px;
    color: var(--vscode-editorLineNumber-foreground); user-select: none;
}
</style>
</head>
<body>
<div class="container">
    <div class="pane" id="xslt-pane">
        <div class="pane-header">Stylesheet <select id="file-select">${fileOptions}</select></div>
        ${filePanes}
    </div>
    <div class="pane" id="output-pane">
        <div class="pane-header">Transform output ${hint}</div>
        <div id="output-content">${outputHtml}</div>
    </div>
</div>
<script nonce="${nonce}">
const vscode = acquireVsCodeApi();
const { byLine, files } = JSON.parse(${JSON.stringify(payload)});
const select = document.getElementById('file-select');

function showFile(idx) {
    select.value = String(idx);
    document.querySelectorAll('.file').forEach(el => { el.hidden = el.dataset.file !== String(idx); });
}
function clearHighlights() {
    document.querySelectorAll('.highlight').forEach(el => el.classList.remove('highlight'));
}
function lineOf(event) {
    const el = event.target.closest('.line');
    return el ? { el, line: parseInt(el.dataset.line, 10) } : undefined;
}

select.addEventListener('change', () => showFile(select.value));

// One listener per pane (not per line) so large outputs stay responsive
const output = document.getElementById('output-content');
output.addEventListener('click', event => {
    const hit = lineOf(event);
    if (!hit) { return; }
    clearHighlights();
    hit.el.classList.add('highlight');
    const c = byLine[hit.line];
    if (!c) { return; }
    showFile(c[0]);
    const target = document.querySelector('.file[data-file="' + c[0] + '"] .line[data-line="' + c[1] + '"]');
    if (target) {
        target.classList.add('highlight');
        target.scrollIntoView({ block: 'center' });
    }
});
output.addEventListener('dblclick', event => {
    const hit = lineOf(event);
    const c = hit && byLine[hit.line];
    if (c) { vscode.postMessage({ type: 'open', file: files[c[0]], line: c[1] }); }
});

document.getElementById('xslt-pane').addEventListener('click', event => {
    const hit = lineOf(event);
    if (!hit) { return; }
    const f = parseInt(hit.el.closest('.file').dataset.file, 10);
    clearHighlights();
    hit.el.classList.add('highlight');
    let first = true;
    for (let o = 1; o < byLine.length; o++) {
        const c = byLine[o];
        if (c && c[0] === f && c[1] === hit.line && (!byLine[o - 1] || byLine[o - 1][0] !== f || byLine[o - 1][1] !== hit.line)) {
            const out = output.querySelector('.line[data-line="' + o + '"]');
            if (out) {
                out.classList.add('highlight');
                if (first) { out.scrollIntoView({ block: 'center' }); first = false; }
            }
        }
    }
});
window.addEventListener('message', ev => {
    if (ev.data.type === 'selectFirstProblem') {
        const line = output.querySelector('.line.error-line');
        if (line) { line.scrollIntoView({ block: 'center' }); line.click(); }
    }
});
document.getElementById('xslt-pane').addEventListener('dblclick', event => {
    const hit = lineOf(event);
    if (!hit) { return; }
    const f = parseInt(hit.el.closest('.file').dataset.file, 10);
    vscode.postMessage({ type: 'open', file: files[f], line: hit.line });
});
</script>
</body>
</html>`;
    }
}

function escapeHtml(text: string): string {
    return text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}
