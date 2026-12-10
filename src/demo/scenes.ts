import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';

/*
 * Drives VS Code through the extension's features at a human pace, for the
 * README GIFs (see runDemo.ts). Scenes write start/end markers plus pointer
 * moves, clicks and key presses; the recorder draws the pointer from those.
 *
 * Pointer positions are in window points for the demo layout (1440 x 900
 * window, window.zoomLevel 1, editor font 14). They were measured on
 * recordings with `DEMO_SCENES=calibrate` and the grid of overlay.swift.
 */

const markers = process.env.DEMO_MARKERS!;
const only = process.env.DEMO_SCENES?.split(',').filter(Boolean);
const ws = () => vscode.workspace.workspaceFolders![0].uri.fsPath;
const file = (name: string) => path.join(ws(), name);
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const cmd = <T = unknown>(id: string, ...args: unknown[]) => vscode.commands.executeCommand<T>(id, ...args);

function log(entry: Record<string, unknown>): void {
    fs.appendFileSync(markers, JSON.stringify({ ...entry, t: Date.now() }) + '\n');
}
const mark = (scene: string, event: 'start' | 'end') => log({ scene, event });

// ─── Layout (window points) ───────────────────────────────────────────

const L = {
    lens: { validate: [176, 89], preview: [242, 89], peppol: [328, 89], transform: [184, 89], autoTransform: [280, 89] },
    quickPickItem: [524, 97],
    problemRow: (n: number) => [420, 650 + n * 27],
    statusLeft: [118, 881],
    previewAttachmentsTab: [924, 105],
    text: { left: 150, char: 10.12, firstLineWithLens: 111, top: 89, line: 25.2 },
};

/** Point of a text position in the active editor (column 0 = start of the line). */
function textPoint(editor: vscode.TextEditor, line: number, col: number): [number, number] {
    const top = editor.visibleRanges[0]?.start.line ?? 0;
    const y = top === 0 ? L.text.firstLineWithLens + line * L.text.line : L.text.top + (line - top) * L.text.line;
    return [L.text.left + col * L.text.char, y];
}

// ─── Pointer ──────────────────────────────────────────────────────────

let pointerAt: [number, number] = [720, 450];

/** Glides the pointer to (x, y); the duration grows with the distance. */
async function move(to: number[], pause = 350): Promise<void> {
    const [x, y] = to;
    const dist = Math.hypot(x - pointerAt[0], y - pointerAt[1]);
    const ms = Math.round(Math.min(1300, 450 + dist * 0.9));
    log({ pointer: 'move', x, y, ms });
    pointerAt = [x, y];
    await sleep(ms + pause);
}

async function click(): Promise<void> {
    log({ pointer: 'click' });
    await sleep(250);
}

/** Moves to a target, clicks, then runs what the click does. */
async function clickOn<T>(to: number[], action: () => PromiseLike<T> | T): Promise<T> {
    await move(to);
    await click();
    return action();
}

/** Shows a key combination on screen, then runs what it does. */
async function keys<T>(caption: string, action: () => PromiseLike<T> | T): Promise<T> {
    log({ key: caption });
    await sleep(500);
    return action();
}

// ─── Helpers ──────────────────────────────────────────────────────────

async function waitFor<T>(fn: () => T | undefined | Promise<T | undefined>, timeoutMs = 60000): Promise<T> {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        const v = await fn();
        if (v) {
            return v;
        }
        await sleep(200);
    }
    throw new Error('demo step timed out');
}

/** Opens a file scrolled to the top, with the cursor on line 1. */
async function open(name: string): Promise<vscode.TextEditor> {
    const editor = await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(file(name)), {
        viewColumn: vscode.ViewColumn.One, preview: false, selection: new vscode.Range(0, 0, 0, 0),
    });
    editor.revealRange(new vscode.Range(0, 0, 0, 0), vscode.TextEditorRevealType.AtTop);
    return editor;
}

let currentScene = '';
/** Starts the recording of the current scene (after its files are open). */
async function begin(): Promise<void> {
    // Long enough for the text actions (CodeLens) to appear
    await sleep(1500);
    // In the recording window the stylesheet's text actions are sometimes
    // computed but not drawn; switching CodeLens off and on redraws them
    const editorConfig = vscode.workspace.getConfiguration('editor');
    await editorConfig.update('codeLens', false, vscode.ConfigurationTarget.Global);
    await sleep(300);
    await editorConfig.update('codeLens', true, vscode.ConfigurationTarget.Global);
    await sleep(1200);
    mark(currentScene, 'start');
}

/** Opens the Command Palette (⇧⌘P) showing `text`. */
async function palette(text: string): Promise<void> {
    log({ key: '⇧⌘P' });
    await sleep(500);
    await cmd('workbench.action.quickOpen', `>${text}`);
    await sleep(1600);
}

/** Picks the first entry of the open Command Palette or quick pick with the pointer. */
async function pickFirst<T>(action: () => PromiseLike<T> | T): Promise<T> {
    return clickOn(L.quickPickItem, action);
}

/** Types into the active editor at `pos`, one character at a time. */
async function type(editor: vscode.TextEditor, pos: vscode.Position, text: string, delay = 85): Promise<void> {
    let p = pos;
    editor.selection = new vscode.Selection(p, p);
    for (const ch of text) {
        await editor.edit(b => b.insert(p, ch), { undoStopBefore: false, undoStopAfter: false });
        p = ch === '\n' ? new vscode.Position(p.line + 1, 0) : p.translate(0, 1);
        editor.selection = new vscode.Selection(p, p);
        await sleep(delay);
    }
}

function lineOf(editor: vscode.TextEditor, needle: string): number {
    return editor.document.getText().split('\n').findIndex(l => l.includes(needle));
}

async function reset(): Promise<void> {
    await cmd('workbench.action.closeAllEditors');
    await cmd('workbench.action.closePanel');
    await cmd('workbench.action.closeSidebar');
    await cmd('notifications.clearAll');
    await sleep(600);
}

const errors = (uri: vscode.Uri) => vscode.languages.getDiagnostics(uri).filter(d => d.severity === vscode.DiagnosticSeverity.Error);

// ─── Scenes ───────────────────────────────────────────────────────────

/** A scene may return a cleanup step, run after recording stops. */
const scenes: Record<string, () => Promise<void | (() => Promise<void>)>> = {
    /** Validate an invoice, see the problems, fix one, validate on save. */
    async validate() {
        const editor = await open('invoice.xml');
        await begin();
        await sleep(1800);
        await clickOn(L.lens.validate, () => cmd('xslt-transformer.validateUbl'));
        await waitFor(() => errors(editor.document.uri).length > 0 || undefined);
        await sleep(2200);
        // The status bar shows the result; clicking it opens the Problems panel
        await clickOn(L.statusLeft, () => cmd('workbench.actions.view.problems'));
        await sleep(1200);
        await move(L.problemRow(0), 1800);
        await move(L.problemRow(1), 2200);
        await cmd('notifications.clearAll');
        // Add the missing issue date after the invoice number
        const line = lineOf(editor, '<cbc:ID>');
        const end = editor.document.lineAt(line).range.end;
        await clickOn(textPoint(editor, line, end.character), () => {
            editor.selection = new vscode.Selection(end, end);
        });
        await move([pointerAt[0] + 160, pointerAt[1] + 70], 200);
        await type(editor, end, '\n  <cbc:IssueDate>2026-12-01</cbc:IssueDate>');
        await sleep(800);
        await keys('⌘S', () => editor.document.save());
        await waitFor(() => errors(editor.document.uri).length === 0 || undefined);
        await sleep(800);
        await move(L.statusLeft, 3500);
    },

    /** Transform with a stylesheet; the problem in the output links back to the XSLT line. */
    async transform() {
        await open('order.xml');
        const xsl = await open('order-to-invoice.xsl');
        await begin();
        await sleep(1800);
        const run = clickOn(L.lens.transform, () => cmd('xslt-transformer.transform'));
        await sleep(2500);
        await pickFirst(() => cmd('workbench.action.acceptSelectedQuickOpenItem'));
        await run;
        const output = await waitFor(() => vscode.window.activeTextEditor?.document.uri.scheme === 'untitled' ? vscode.window.activeTextEditor : undefined);
        await waitFor(() => errors(output.document.uri).length > 0 || undefined);
        await cmd('workbench.actions.view.problems');
        await cmd('workbench.action.focusActiveEditorGroup');
        await sleep(2500);
        // Put the cursor on the element in error and open the Quick Fix menu
        const d = errors(output.document.uri)[0];
        const at = d.range.start.translate(0, 2);
        await clickOn(textPoint(output, at.line, at.character), () => {
            output.selection = new vscode.Selection(at, at);
        });
        await sleep(600);
        await keys('⌘.', () => cmd('editor.action.quickFix'));
        await sleep(1500);
        const [x, y] = textPoint(output, at.line, at.character);
        await clickOn([x + 140, y + 52], () => cmd('acceptSelectedCodeAction'));
        await waitFor(() => vscode.window.activeTextEditor?.document.uri.fsPath === xsl.document.uri.fsPath || undefined);
        await sleep(600);
        const sel = vscode.window.activeTextEditor!.selection.start.line;
        await move(textPoint(vscode.window.activeTextEditor!, sel, 22), 3500);
    },

    /** Auto-transform: the problem shows on the XSLT line; fixed by moving the line up and saving. */
    async 'auto-transform'() {
        await open('order.xml');
        const xsl = await open('order-to-invoice.xsl');
        const original = xsl.document.getText();
        await begin();
        await sleep(1800);
        const run = clickOn(L.lens.autoTransform, () => cmd('xslt-transformer.startWatch'));
        await sleep(2500);
        await pickFirst(() => cmd('workbench.action.acceptSelectedQuickOpenItem'));
        await run;
        await vscode.window.showTextDocument(xsl.document, vscode.ViewColumn.One);
        await waitFor(() => errors(xsl.document.uri).length > 0 || undefined);
        await cmd('workbench.actions.view.problems');
        await cmd('workbench.action.focusActiveEditorGroup');
        const editor = vscode.window.activeTextEditor!;
        const bad = errors(xsl.document.uri)[0].range.start.line;
        editor.revealRange(new vscode.Range(bad - 9, 0, bad - 9, 0), vscode.TextEditorRevealType.AtTop);
        await sleep(1500);
        // Hover the line with the problem
        const col = editor.document.lineAt(bad).firstNonWhitespaceCharacterIndex;
        await clickOn(textPoint(editor, bad, col + 4), () => {
            editor.selection = new vscode.Selection(bad, col + 4, bad, col + 4);
        });
        await cmd('editor.action.showHover');
        await sleep(3500);
        await cmd('editor.action.hideHover');
        // cbc:DueDate must come before cbc:InvoiceTypeCode
        await keys('⌥↑', () => cmd('editor.action.moveLinesUpAction'));
        await sleep(1500);
        await keys('⌘S', () => xsl.document.save());
        await waitFor(() => errors(xsl.document.uri).length === 0 || undefined);
        await sleep(800);
        await move(L.statusLeft, 3500);
        return async () => {
            await cmd('xslt-transformer.stopWatch');
            // The fix was saved; put the broken example back for the next scenes
            fs.writeFileSync(xsl.document.uri.fsPath, original);
            await vscode.window.showTextDocument(xsl.document);
            await cmd('workbench.action.files.revert');
        };
    },

    /** Stylesheet and output side by side. */
    async mapping() {
        await open('order.xml');
        await open('order-to-invoice.xsl');
        await begin();
        await sleep(1500);
        await palette('UBL Validator: Show XSLT-to-Output Mapping');
        const run = pickFirst(() => cmd('xslt-transformer.showMapping'));
        await sleep(2500);
        await pickFirst(() => cmd('workbench.action.acceptSelectedQuickOpenItem'));
        await run;
        // Give the mapping view the whole window
        await cmd('workbench.action.closeEditorsInOtherGroups');
        await sleep(2000);
        await clickOn([1000, 366], () => cmd('xslt-transformer._mappingSelectFirstProblem'));
        await sleep(1500);
        await move([420, 520], 4000);
    },

    /** Readable invoice and its attachments, updating as you type. */
    async preview() {
        const editor = await open('invoice-with-pdf.xml');
        await begin();
        await sleep(1800);
        await clickOn(L.lens.preview, () => cmd('xslt-transformer.showPreview'));
        await waitFor(async () => /Amount due/.test(await cmd<string>('xslt-transformer._previewText') ?? '') || undefined);
        await sleep(1500);
        await move([1500 / 2 + 320, 560], 2500);
        // Edit the seller's name: the preview follows
        const line = lineOf(editor, 'Northwind Supplies BV</cbc:Name>');
        const col = editor.document.lineAt(line).text.indexOf(' BV</cbc:Name>');
        const pos = new vscode.Position(line, col);
        await clickOn(textPoint(editor, line, col), () => {
            editor.selection = new vscode.Selection(pos, pos);
        });
        await move([pointerAt[0] + 120, pointerAt[1] + 60], 200);
        await type(editor, pos, ' Group', 160);
        await sleep(1500);
        await move([1000, 445], 2500);
        await clickOn(L.previewAttachmentsTab, () => cmd('xslt-transformer._previewShowTab', 'att'));
        await sleep(1500);
        await move([1100, 600], 4000);
        return async () => {
            await vscode.window.showTextDocument(editor.document);
            await cmd('workbench.action.files.revert');
        };
    },

    /** Is the receiver on Peppol, and does it accept this document? */
    async peppol() {
        await open('peppol-invoice.xml');
        await begin();
        await sleep(1800);
        await clickOn(L.lens.peppol, () => cmd('xslt-transformer.peppolCheck'));
        await waitFor(async () => {
            const t = await cmd<string>('xslt-transformer._peppolViewText') ?? '';
            return /SMP signature/.test(t) && !/checking/.test(t) || undefined;
        });
        await sleep(1000);
        await move([230, 170], 2500);
        await move([200, 310], 2000);
        await move([230, 455], 3000);
        await move([200, 620], 3500);
    },
};

/** Holds a few layouts still so pointer targets can be measured (DEMO_SCENES=calibrate). */
async function calibrate(): Promise<void> {
    const step = async (name: string, f: () => PromiseLike<unknown>) => {
        await f();
        await sleep(1500);
        mark(name, 'start');
        await sleep(1500);
        mark(name, 'end');
    };
    await step('cal-editor', async () => {
        await open('order.xml');
        await open('invoice.xml');
        await cmd('xslt-transformer.validateUbl');
        await waitFor(() => vscode.languages.getDiagnostics(vscode.Uri.file(file('invoice.xml'))).length > 0 || undefined);
        await cmd('workbench.actions.view.problems');
        await cmd('notifications.clearAll');
    });
    await step('cal-palette', () => cmd('workbench.action.quickOpen', '>UBL Validator: Validate'));
    await step('cal-xsl', async () => {
        await cmd('workbench.action.closeQuickOpen');
        await open('order-to-invoice.xsl');
    });
    await step('cal-mapping', async () => {
        await open('order.xml');
        await open('order-to-invoice.xsl');
        const run = cmd('xslt-transformer.showMapping');
        await sleep(2000);
        await cmd('workbench.action.acceptSelectedQuickOpenItem');
        await run;
        await sleep(3000);
    });
    await step('cal-preview', async () => {
        await reset();
        await open('invoice-with-pdf.xml');
        await cmd('xslt-transformer.showPreview');
        await sleep(3000);
    });
    await step('cal-peppol', async () => {
        await reset();
        await open('peppol-invoice.xml');
        await cmd('xslt-transformer.peppolCheck');
        await sleep(5000);
    });
}

export async function run(): Promise<void> {
    await vscode.extensions.getExtension('AndreiVasilcin.xslt-transformer')!.activate();
    await reset();
    // Warm up Java and the rule caches so the recording doesn't show first-run waits.
    // Transforming once with order.xml (the only open XML file now) makes it the
    // "last used" input, which the picker then offers first.
    await open('order.xml');
    await open('order-to-invoice.xsl');
    const first = cmd('xslt-transformer.transform');
    await sleep(2000);
    await cmd('workbench.action.acceptSelectedQuickOpenItem');
    await first;
    await sleep(3000);
    await reset();
    if (only?.includes('calibrate')) {
        await calibrate();
        return;
    }
    await open('invoice-with-pdf.xml');
    await cmd('xslt-transformer.validateUbl');
    await sleep(8000);
    for (const [name, scene] of Object.entries(scenes)) {
        if (only && !only.includes(name)) {
            continue;
        }
        await reset();
        pointerAt = [720, 450];
        log({ pointer: 'move', x: 720, y: 450, ms: 0 });
        currentScene = name;
        const cleanup = await scene();
        mark(name, 'end');
        await sleep(500);
        await cleanup?.();
    }
    await reset();
}
