import { randomBytes } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { detectUblDocumentFromContent, unwrapSbdh } from '../validation/documentDetector';
import { declareUtf8 } from '../validation/validator';
import { writeTempFile } from '../utils/tempFile';
import { getHelper } from '../services';
import { Attachment, extractAttachments, safeFileName, canOpenExternally } from './attachments';

const TEXT_PREVIEW_LIMIT = 200_000;

/**
 * "UBL Preview" panel beside the editor: a readable rendering of the active UBL
 * document plus its embedded attachments (PDFs drawn with pdf.js, images and
 * text inline). Follows the active UBL editor and updates while you type.
 */
export class UblPreview implements vscode.Disposable {
    private panel: vscode.WebviewPanel | undefined;
    private documentUri: vscode.Uri | undefined;
    private attachments: Attachment[] = [];
    private timer: NodeJS.Timeout | undefined;
    private generation = 0;
    private readonly disposables: vscode.Disposable[] = [];
    /** Text the webview last rendered (used by the end-to-end tests) */
    lastRenderedText = '';

    constructor(private readonly extensionUri: vscode.Uri) {
        this.disposables.push(
            vscode.window.onDidChangeActiveTextEditor(editor => {
                if (this.panel && editor && this.isUbl(editor.document)) {
                    this.documentUri = editor.document.uri;
                    this.schedule(0);
                }
            }),
            vscode.workspace.onDidChangeTextDocument(e => {
                if (this.panel && e.document.uri.toString() === this.documentUri?.toString()) {
                    this.schedule(500);
                }
            })
        );
    }

    private isUbl(doc: vscode.TextDocument): boolean {
        return (doc.languageId === 'xml' || /\.xml$/i.test(doc.uri.path)) && !!detectUblDocumentFromContent(doc.getText());
    }

    /** Opens (or reveals) the preview for the active editor's document. */
    show(): void {
        const doc = vscode.window.activeTextEditor?.document;
        if (!doc || !this.isUbl(doc)) {
            vscode.window.showInformationMessage('Open a UBL document (Invoice, CreditNote, Order, ...) to preview it.');
            return;
        }
        this.documentUri = doc.uri;
        if (this.panel) {
            this.panel.reveal(vscode.ViewColumn.Beside, true);
        } else {
            const pdfjsRoot = vscode.Uri.joinPath(this.extensionUri, 'media', 'pdfjs');
            this.panel = vscode.window.createWebviewPanel('ublPreview', 'UBL Preview', { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true }, {
                enableScripts: true,
                retainContextWhenHidden: true,
                localResourceRoots: [pdfjsRoot],
            });
            this.panel.iconPath = vscode.Uri.joinPath(this.extensionUri, 'media', 'ubl-validator.svg');
            this.panel.webview.html = this.html(this.panel.webview);
            this.panel.webview.onDidReceiveMessage(msg => this.onMessage(msg), null, this.disposables);
            this.panel.onDidDispose(() => {
                this.panel = undefined;
            }, null, this.disposables);
        }
        this.schedule(0);
    }

    /** Switches the panel to the "doc" or "att" tab (used by the demo recordings). */
    showTab(tab: 'doc' | 'att'): void {
        void this.panel?.webview.postMessage({ type: 'showTab', tab });
    }

    private schedule(delay: number): void {
        if (this.timer) {
            clearTimeout(this.timer);
        }
        this.timer = setTimeout(() => void this.render(), delay);
    }

    private findDocument(): vscode.TextDocument | undefined {
        return vscode.workspace.textDocuments.find(d => d.uri.toString() === this.documentUri?.toString());
    }

    private async render(): Promise<void> {
        const doc = this.findDocument();
        if (!this.panel || !doc) {
            return;
        }
        const generation = ++this.generation;
        const content = doc.getText();
        const name = path.basename(doc.uri.fsPath || doc.uri.path);
        this.panel.title = `Preview ${name}`;

        const { attachments, external } = extractAttachments(content);
        this.attachments = attachments;
        const attachmentInfo = attachments.map(a => ({
            index: a.index, key: a.key, referenceId: a.referenceId, description: a.description, documentTypeCode: a.documentTypeCode,
            mimeCode: a.mimeCode, filename: a.filename, line: a.line, size: a.data?.length,
            detectedMime: a.detectedMime, problems: a.problems, warnings: a.warnings,
            canOpen: canOpenExternally(a),
        }));

        let html = '';
        let error: string | undefined;
        const tmp = writeTempFile(declareUtf8(unwrapSbdh(content)), '.xml');
        try {
            const xsl = vscode.Uri.joinPath(this.extensionUri, 'media', 'preview', 'ubl-preview.xsl').fsPath;
            const result = await getHelper().transform(xsl, tmp.filePath, true, {
                sandboxRoots: [path.dirname(xsl)],
                timeoutMs: 30_000,
            });
            html = result.output;
        } catch (e: any) {
            error = describeParseError(e);
        } finally {
            tmp.cleanup();
        }
        if (generation !== this.generation || !this.panel) {
            return;
        }
        void this.panel.webview.postMessage({ type: 'document', name, html, error, attachments: attachmentInfo, external });
    }

    private async onMessage(msg: { type: string; index?: number; line?: number; text?: string; uri?: string }): Promise<void> {
        const a = msg.index !== undefined ? this.attachments[msg.index] : undefined;
        switch (msg.type) {
            case 'rendered':
                this.lastRenderedText = msg.text ?? '';
                break;
            case 'loadAttachment':
                if (a?.data && this.panel) {
                    const kind = this.kindOf(a);
                    void this.panel.webview.postMessage({
                        type: 'attachmentData',
                        key: a.key,
                        kind,
                        mime: a.detectedMime ?? a.mimeCode,
                        // Sent as bytes: no base64 round trip for large PDFs
                        bytes: kind === 'pdf' || kind === 'image' ? new Uint8Array(a.data) : undefined,
                        text: kind === 'text' ? a.data.subarray(0, TEXT_PREVIEW_LIMIT).toString('utf8') : undefined,
                        truncated: kind === 'text' && a.data.length > TEXT_PREVIEW_LIMIT,
                    });
                }
                break;
            case 'saveAttachment':
                if (a?.data) {
                    const target = await vscode.window.showSaveDialog({
                        defaultUri: vscode.Uri.file(path.join(os.homedir(), safeFileName(a))),
                        saveLabel: 'Save Attachment',
                    });
                    if (target) {
                        await vscode.workspace.fs.writeFile(target, a.data);
                        vscode.window.setStatusBarMessage(`Saved ${path.basename(target.fsPath)}`, 4000);
                    }
                }
                break;
            case 'openAttachment':
                if (a?.data) {
                    if (!canOpenExternally(a)) {
                        // Opening runs whatever app the system picks; only known document types are opened
                        const choice = await vscode.window.showWarningMessage(
                            `"${a.filename ?? 'This attachment'}" is not opened with an external app: its content ` +
                            `(${a.detectedMime ?? 'unknown type'}) is not a type Peppol allows, or doesn't match its mimeCode (${a.mimeCode ?? 'none'}).`,
                            'Save As…'
                        );
                        if (choice) {
                            await this.onMessage({ type: 'saveAttachment', index: a.index });
                        }
                        break;
                    }
                    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ubl-attachment-'));
                    const file = path.join(dir, safeFileName(a));
                    fs.writeFileSync(file, a.data);
                    await vscode.env.openExternal(vscode.Uri.file(file));
                }
                break;
            case 'openLink':
                // Only web links; VS Code asks before opening domains the user hasn't trusted
                if (msg.uri && /^https?:\/\//i.test(msg.uri)) {
                    await vscode.env.openExternal(vscode.Uri.parse(msg.uri));
                }
                break;
            case 'copy':
                if (msg.text) {
                    await vscode.env.clipboard.writeText(msg.text);
                    vscode.window.setStatusBarMessage('Copied', 2000);
                }
                break;
            case 'reveal': {
                const doc = this.findDocument();
                if (doc && msg.line) {
                    const pos = new vscode.Position(msg.line - 1, 0);
                    await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.One, selection: new vscode.Range(pos, pos) });
                }
                break;
            }
        }
    }

    private kindOf(a: Attachment): 'pdf' | 'image' | 'text' | 'binary' {
        const mime = a.detectedMime ?? a.mimeCode ?? '';
        if (mime === 'application/pdf') {
            return 'pdf';
        }
        if (/^image\/(png|jpeg|gif)$/.test(mime)) {
            return 'image';
        }
        if (/^text\/|xml$/.test(mime)) {
            return 'text';
        }
        return 'binary';
    }

    private html(webview: vscode.Webview): string {
        const nonce = randomBytes(16).toString('base64');
        const pdfjs = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'media', 'pdfjs', 'pdf.min.mjs'));
        const worker = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'media', 'pdfjs', 'pdf.worker.min.mjs'));
        const csp = [
            "default-src 'none'",
            `img-src ${webview.cspSource} data: blob:`,
            `style-src ${webview.cspSource} 'unsafe-inline'`,
            `script-src 'nonce-${nonce}' ${webview.cspSource}`,
            'worker-src blob:',
            `connect-src ${webview.cspSource}`,
            `font-src ${webview.cspSource} data:`,
        ].join('; ');
        return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<style>
body { font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); color: var(--vscode-foreground); padding: 0 16px 24px; }
.tabs { position: sticky; top: 0; z-index: 2; display: flex; gap: 2px; background: var(--vscode-editor-background); border-bottom: 1px solid var(--vscode-panel-border); padding-top: 8px; }
.tab { padding: 6px 12px; cursor: pointer; border: none; background: none; color: var(--vscode-descriptionForeground); border-bottom: 2px solid transparent; font: inherit; }
.tab.active { color: var(--vscode-foreground); border-bottom-color: var(--vscode-focusBorder); }
.badge { background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); border-radius: 8px; padding: 0 6px; font-size: 11px; margin-left: 4px; }
.muted { color: var(--vscode-descriptionForeground); }
.small { font-size: 0.92em; }
.mono { font-family: var(--vscode-editor-font-family); }
.error { color: var(--vscode-errorForeground); }
.warn { color: var(--vscode-editorWarning-foreground); }
.ok { color: var(--vscode-testing-iconPassed, #3fb950); }
/* Invoice */
.ubl-doc h1 { font-size: 1.5em; margin: 16px 0 4px; font-weight: 600; }
.ubl-doc h2 { font-size: 1.05em; margin: 22px 0 8px; font-weight: 600; }
.ubl-doc h3 { font-size: 0.85em; text-transform: uppercase; letter-spacing: .05em; margin: 0 0 6px; color: var(--vscode-descriptionForeground); }
.docid { font-family: var(--vscode-editor-font-family); }
.title { display: flex; justify-content: space-between; flex-wrap: wrap; gap: 16px; border-bottom: 1px solid var(--vscode-panel-border); padding-bottom: 12px; }
.facts td { padding: 1px 8px 1px 0; vertical-align: top; }
.parties { display: grid; grid-template-columns: repeat(auto-fit, minmax(250px, 1fr)); gap: 12px; margin-top: 14px; }
.party { border: 1px solid var(--vscode-panel-border); border-radius: 4px; padding: 10px; }
.party .name { font-weight: 600; }
.addr { margin: 4px 0; }
.ids td { padding: 1px 8px 1px 0; vertical-align: top; }
.ids { width: 100%; }
/* The label column takes only what it needs, so IDs and VAT numbers stay on one line */
.ids td:first-child { color: var(--vscode-descriptionForeground); white-space: nowrap; width: 1%; }
.notes p { margin: 6px 0; padding: 6px 10px; border-left: 3px solid var(--vscode-textBlockQuote-border); background: var(--vscode-textBlockQuote-background); }
table.grid { width: 100%; border-collapse: collapse; }
table.grid th { text-align: left; font-weight: 600; border-bottom: 1px solid var(--vscode-panel-border); padding: 4px 6px; }
table.grid td { border-bottom: 1px solid var(--vscode-panel-border); padding: 5px 6px; vertical-align: top; }
.num { text-align: right; white-space: nowrap; }
.bottom { display: grid; grid-template-columns: minmax(0, 3fr) minmax(220px, 2fr); gap: 24px; }
table.sum { width: 100%; border-collapse: collapse; }
table.sum td { padding: 3px 0; }
table.sum tr.due td { font-weight: 700; font-size: 1.1em; border-top: 2px solid var(--vscode-foreground); padding-top: 6px; }
.pay { margin-bottom: 8px; }
.pay .name { font-weight: 600; }
/* Attachments */
.att { border: 1px solid var(--vscode-panel-border); border-radius: 4px; margin: 14px 0; }
.att-head { display: flex; justify-content: space-between; gap: 10px; padding: 8px 10px; flex-wrap: wrap; border-bottom: 1px solid var(--vscode-panel-border); }
.att-head .fname { font-weight: 600; }
.att-body { padding: 10px; }
.att ul { margin: 6px 0 0; padding-left: 18px; }
.pages canvas { display: block; max-width: 100%; margin: 0 auto 12px; box-shadow: 0 1px 4px rgba(0,0,0,.35); background: white; }
.att-body img { max-width: 100%; background: white; }
pre.text { white-space: pre-wrap; max-height: 600px; overflow: auto; background: var(--vscode-textCodeBlock-background); padding: 8px; }
button.act { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); border: none; padding: 3px 9px; border-radius: 2px; cursor: pointer; font: inherit; }
button.act:hover { background: var(--vscode-button-secondaryHoverBackground); }
a { color: var(--vscode-textLink-foreground); cursor: pointer; }
.banner { position: sticky; top: 38px; z-index: 1; margin: 8px 0; padding: 6px 10px; border-left: 3px solid var(--vscode-editorWarning-foreground); background: var(--vscode-inputValidation-warningBackground, var(--vscode-textBlockQuote-background)); }
/* Long words (IDs, URLs, base64) must not widen the page */
.ubl-doc td, .party, .notes p, .att-head, ul.ext li { overflow-wrap: anywhere; }
.clamp { display: -webkit-box; -webkit-line-clamp: 4; -webkit-box-orient: vertical; overflow: hidden; cursor: pointer; }
.clamp.open { display: block; -webkit-line-clamp: unset; }
table.grid tr.sub td:nth-child(2) { padding-left: 22px; }
table.grid tr.sub td:first-child::before { content: '↳ '; }
.status-ok { color: var(--vscode-testing-iconPassed, #3fb950); font-weight: 600; }
.status-bad { color: var(--vscode-errorForeground); font-weight: 600; }
.status-mid { color: var(--vscode-editorWarning-foreground); font-weight: 600; }
@media (max-width: 620px) {
  .bottom { grid-template-columns: 1fr; gap: 0; }
  table.lines th:nth-child(5), table.lines td:nth-child(5) { display: none; }
  body { padding: 0 8px 16px; }
}
</style>
</head>
<body>
<div class="tabs">
  <button class="tab active" data-tab="doc">Document</button>
  <button class="tab" data-tab="att">Attachments<span class="badge" id="att-count">0</span></button>
</div>
<div id="doc"><p class="muted">Rendering…</p></div>
<div id="att" hidden></div>
<script nonce="${nonce}">
window.PDFJS_URL = ${JSON.stringify(pdfjs.toString())};
window.PDFJS_WORKER_URL = ${JSON.stringify(worker.toString())};
</script>
<script nonce="${nonce}" type="module">
const vscode = acquireVsCodeApi();
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const docEl = document.getElementById('doc');
const attEl = document.getElementById('att');
let pdfjsLib;
/** Attachment cards by content key, reused while the attachment doesn't change */
const cards = new Map();
let hasGoodRender = false;

async function pdfjs() {
  if (!pdfjsLib) {
    pdfjsLib = await import(window.PDFJS_URL);
    // Workers can't be loaded cross-origin from webview resources: load the code into a blob URL
    const code = await (await fetch(window.PDFJS_WORKER_URL)).text();
    pdfjsLib.GlobalWorkerOptions.workerSrc = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
  }
  return pdfjsLib;
}

function report() {
  vscode.postMessage({ type: 'rendered', text: (docEl.hidden ? '' : docEl.innerText) + '\\n' + attEl.innerText });
}

document.querySelector('.tabs').addEventListener('click', ev => {
  const t = ev.target.closest('.tab');
  if (!t) return;
  document.querySelectorAll('.tab').forEach(x => x.classList.toggle('active', x === t));
  docEl.hidden = t.dataset.tab !== 'doc';
  attEl.hidden = t.dataset.tab !== 'att';
  if (!attEl.hidden) loadVisible();
  report();
});

// Long descriptions and notes are clamped; click to expand
docEl.addEventListener('click', ev => {
  const c = ev.target.closest('.clamp');
  if (c) c.classList.toggle('open');
});

function kb(n) { return n === undefined ? '' : n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(0) + ' KB' : (n / 1048576).toFixed(1) + ' MB'; }

function cardHtml(a) {
  const issues = [...a.problems.map(p => '<li class="error">✗ ' + esc(p) + '</li>'), ...a.warnings.map(w => '<li class="warn">⚠ ' + esc(w) + '</li>')];
  if (!a.problems.length && !a.warnings.length) issues.push('<li class="ok">✓ mimeCode, filename and content look right</li>');
  const open = a.canOpen
    ? '<button class="act" data-act="open">Open externally</button>'
    : '<button class="act" data-act="open" title="Not a type Peppol allows, or the content does not match its mimeCode">Open externally ⚠</button>';
  return '<div class="att-head"><div><span class="fname">' + esc(a.filename || '(no filename)') + '</span> ' +
    '<span class="muted">' + esc(a.mimeCode || '?') + ' · ' + kb(a.size) + (a.referenceId ? ' · ref ' + esc(a.referenceId) : '') + '</span>' +
    (a.description ? '<div class="muted small" dir="auto">' + esc(a.description) + '</div>' : '') + '</div>' +
    '<div class="att-actions"><button class="act" data-act="reveal">Line ' + a.line + '</button> ' +
    (a.size ? '<button class="act" data-act="save">Save…</button> ' + open : '') + '</div></div>' +
    '<div class="att-body"><ul>' + issues.join('') + '</ul><div class="content"></div></div>';
}

function renderAttachments(list, external) {
  document.getElementById('att-count').textContent = list.length;
  const keep = new Set();
  const frag = document.createDocumentFragment();
  for (const a of list) {
    let card = cards.get(a.key);
    if (!card) {
      card = document.createElement('div');
      card.className = 'att';
      card.innerHTML = cardHtml(a);
      cards.set(a.key, card);
    } else {
      // Same content: keep what was drawn, refresh the line number and position
      const reveal = card.querySelector('[data-act="reveal"]');
      if (reveal) reveal.textContent = 'Line ' + a.line;
    }
    card.dataset.index = a.index;
    card.dataset.key = a.key;
    card.dataset.line = a.line;
    keep.add(a.key);
    frag.appendChild(card);
  }
  for (const k of [...cards.keys()]) if (!keep.has(k)) cards.delete(k);
  if (!list.length && !external.length) {
    attEl.replaceChildren();
    attEl.innerHTML = '<p class="muted">No embedded attachments or external references.</p>';
    return;
  }
  attEl.replaceChildren(frag);
  if (external.length) {
    const ext = document.createElement('div');
    ext.innerHTML = '<h3>External references</h3><ul class="ext">' + external.map(e => {
      const web = /^https?:\\/\\//i.test(e.uri);
      return '<li><span class="mono">' + esc(e.uri) + '</span>' + (e.description ? ' <span class="muted" dir="auto">— ' + esc(e.description) + '</span>' : '') +
        ' <button class="act" data-link="' + esc(e.uri) + '" data-act="copy">Copy</button>' +
        (web ? ' <button class="act" data-link="' + esc(e.uri) + '" data-act="link">Open</button>' : '') + '</li>';
    }).join('') + '</ul>';
    attEl.appendChild(ext);
  }
  // Each attachment is fetched once (cards are kept while their content is unchanged), so switching tabs is instant
  loadVisible();
}

/** Asks for the content of attachments not drawn yet. */
function loadVisible() {
  attEl.querySelectorAll('.att').forEach(el => {
    if (!el.dataset.requested) {
      el.dataset.requested = '1';
      vscode.postMessage({ type: 'loadAttachment', index: Number(el.dataset.index) });
    }
  });
}

attEl.addEventListener('click', ev => {
  const b = ev.target.closest('[data-act]');
  if (!b) return;
  if (b.dataset.link) {
    vscode.postMessage(b.dataset.act === 'link' ? { type: 'openLink', uri: b.dataset.link } : { type: 'copy', text: b.dataset.link });
    return;
  }
  const card = b.closest('.att');
  vscode.postMessage({ type: { reveal: 'reveal', save: 'saveAttachment', open: 'openAttachment' }[b.dataset.act], index: Number(card.dataset.index), line: Number(card.dataset.line) });
});

// PDF pages are drawn when they scroll into view
const pageObserver = new IntersectionObserver(entries => {
  for (const e of entries) {
    if (e.isIntersecting && e.target.drawPage) {
      const draw = e.target.drawPage;
      e.target.drawPage = undefined;
      pageObserver.unobserve(e.target);
      draw();
    }
  }
}, { rootMargin: '600px' });

async function showAttachment(msg) {
  const card = cards.get(msg.key);
  const box = card && card.querySelector('.content');
  if (!box) return;
  try {
    if (msg.kind === 'image') {
      const mime = /^image\\/(png|jpeg|gif)$/.test(msg.mime) ? msg.mime : 'image/png';
      const img = document.createElement('img');
      img.alt = 'attachment';
      img.src = URL.createObjectURL(new Blob([msg.bytes], { type: mime }));
      box.replaceChildren(img);
    } else if (msg.kind === 'text') {
      box.innerHTML = '<pre class="text" dir="auto">' + esc(msg.text) + (msg.truncated ? '\\n… (truncated)' : '') + '</pre>';
    } else if (msg.kind === 'pdf') {
      box.innerHTML = '<p class="muted">Rendering PDF…</p>';
      const lib = await pdfjs();
      const pdf = await lib.getDocument({ data: msg.bytes, isEvalSupported: false, useSystemFonts: true }).promise;
      const pages = document.createElement('div');
      pages.className = 'pages';
      const width = Math.max(300, box.clientWidth || 700);
      const count = Math.min(pdf.numPages, 200);
      for (let n = 1; n <= count; n++) {
        const page = await pdf.getPage(n);
        const base = page.getViewport({ scale: 1 });
        const ratio = window.devicePixelRatio || 1;
        const scale = Math.min(2.5, width / base.width);
        const vp = page.getViewport({ scale: scale * ratio });
        const canvas = document.createElement('canvas');
        canvas.width = vp.width; canvas.height = vp.height;
        canvas.style.width = (vp.width / ratio) + 'px';
        canvas.style.aspectRatio = vp.width + ' / ' + vp.height;
        canvas.drawPage = () => page.render({ canvasContext: canvas.getContext('2d'), viewport: vp, canvas }).promise;
        pages.appendChild(canvas);
        pageObserver.observe(canvas);
      }
      box.innerHTML = '<p class="muted small">' + pdf.numPages + ' page(s)' + (pdf.numPages > count ? ' — showing the first ' + count : '') + '</p>';
      box.appendChild(pages);
    } else {
      box.innerHTML = '<p class="muted">No inline preview for this type — use Save….</p>';
    }
  } catch (e) {
    box.innerHTML = '<p class="error">Could not display this attachment: ' + esc(e.message || e) + '</p>';
  }
  report();
}

window.addEventListener('message', ev => {
  const msg = ev.data;
  if (msg.type === 'document') {
    if (msg.error) {
      // Usually a half-typed tag: keep showing the last version that could be read
      const banner = '<div class="banner" role="status">' + esc(msg.error) + (hasGoodRender ? ' — showing the last version that could be read.' : '') + '</div>';
      const old = docEl.querySelector('.banner');
      if (hasGoodRender) {
        if (old) old.outerHTML = banner; else docEl.insertAdjacentHTML('afterbegin', banner);
      } else {
        docEl.innerHTML = banner;
      }
    } else {
      docEl.innerHTML = msg.html;
      hasGoodRender = true;
      renderAttachments(msg.attachments, msg.external);
    }
    report();
  } else if (msg.type === 'attachmentData') {
    showAttachment(msg);
  } else if (msg.type === 'showTab') {
    document.querySelector('.tab[data-tab="' + msg.tab + '"]')?.click();
  }
});
</script>
</body>
</html>`;
    }

    dispose(): void {
        if (this.timer) {
            clearTimeout(this.timer);
        }
        this.panel?.dispose();
        for (const d of this.disposables) {
            d.dispose();
        }
    }
}

/** A short description of why the preview couldn't read the document (usually an XML error while typing). */
function describeParseError(e: any): string {
    const text = String(e?.message ?? e);
    const m = text.match(/lineNumber:\s*(\d+);\s*columnNumber:\s*\d+;\s*([^\n]*)/);
    return m ? `XML error on line ${m[1]}: ${m[2]}` : text.split('\n')[0];
}
