import * as path from 'path';
import * as vscode from 'vscode';
import { transformAndValidate } from '../pipeline/transformAndValidate';
import { toDiagnostic, countBySeverity } from '../validation/diagnosticsReporter';
import { describeToolError, getValidationContext } from '../services';
import { pickTransformInputs, TransformInputs } from '../commands/inputPicker';
import { JavaToolError } from '../utils/javaRunner';
import { presentTransformResult } from '../commands/transformCommand';
import { collectStylesheetModules } from '../tracing/xsltTracer';
import { getSettings } from '../config/settings';

const DEBOUNCE_MS = 400;

/**
 * Re-runs transform + validation whenever the stylesheet (or any of its
 * includes) or the input XML is saved, and reports problems directly on the
 * XSLT lines that produced the offending output.
 */
export class WatchManager implements vscode.Disposable {
    private readonly diagnostics = vscode.languages.createDiagnosticCollection('ubl-watch');
    private readonly statusBarItem: vscode.StatusBarItem;
    private listeners: vscode.Disposable[] = [];
    private debounceTimer: NodeJS.Timeout | undefined;
    private running = false;
    private pendingRun = false;
    private inputs: TransformInputs | undefined;
    private watchedFiles = new Set<string>();
    /** Aborts the run in progress when watching stops */
    private abort: AbortController | undefined;
    private readonly stateChanged = new vscode.EventEmitter<void>();
    /** Fires when watching starts or stops */
    readonly onDidChangeState = this.stateChanged.event;

    constructor(private readonly context: vscode.ExtensionContext) {
        this.statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
        this.statusBarItem.command = 'xslt-transformer.stopWatch';
    }

    get isWatching(): boolean {
        return this.inputs !== undefined;
    }

    async start(): Promise<void> {
        if (this.inputs) {
            vscode.window.showInformationMessage('Auto-transform is already on.', 'Stop Auto-transform').then(choice => {
                if (choice) {
                    this.stop();
                }
            });
            return;
        }
        const inputs = await pickTransformInputs(this.context);
        if (!inputs) {
            return;
        }
        this.inputs = inputs;
        this.refreshWatchedFiles(inputs);
        vscode.commands.executeCommand('setContext', 'ublValidator.watching', true);
        this.stateChanged.fire();

        const watcher = vscode.workspace.createFileSystemWatcher('**/*.{xsl,xslt,xml}');
        this.listeners = [
            watcher,
            watcher.onDidChange(uri => this.onFileChanged(uri)),
            watcher.onDidCreate(uri => this.onFileChanged(uri)),
            watcher.onDidDelete(uri => this.onFileChanged(uri)),
            vscode.workspace.onDidSaveTextDocument(doc => this.onFileChanged(doc.uri)),
        ];

        this.statusBarItem.text = '$(sync) Auto-transform';
        this.statusBarItem.tooltip = `Transforming ${path.basename(inputs.sourceXml)} with ${path.basename(inputs.xsltStylesheet)} on every save. Click to stop.`;
        this.statusBarItem.show();
        vscode.window.setStatusBarMessage('Auto-transform on — save the stylesheet or input to transform and validate again', 4000);

        await this.runPipeline(true);
    }

    stop(): void {
        if (this.debounceTimer) {
            clearTimeout(this.debounceTimer);
            this.debounceTimer = undefined;
        }
        this.abort?.abort();
        this.abort = undefined;
        this.pendingRun = false;
        for (const l of this.listeners) {
            l.dispose();
        }
        this.listeners = [];
        this.diagnostics.clear();
        this.statusBarItem.hide();
        vscode.commands.executeCommand('setContext', 'ublValidator.watching', false);
        if (this.inputs) {
            this.inputs = undefined;
            this.stateChanged.fire();
            vscode.window.setStatusBarMessage('Auto-transform off', 3000);
        }
    }

    dispose(): void {
        this.stop();
        this.diagnostics.dispose();
        this.statusBarItem.dispose();
        this.stateChanged.dispose();
    }

    /** The stylesheet, every module it includes (even when the last run failed) and the input. */
    private refreshWatchedFiles(inputs: TransformInputs): void {
        for (const f of [inputs.sourceXml, ...collectStylesheetModules(inputs.xsltStylesheet)]) {
            this.watchedFiles.add(path.resolve(f));
        }
    }

    private onFileChanged(uri: vscode.Uri): void {
        if (!this.watchedFiles.has(path.resolve(uri.fsPath))) {
            return;
        }
        if (this.debounceTimer) {
            clearTimeout(this.debounceTimer);
        }
        this.debounceTimer = setTimeout(() => this.runPipeline(false), DEBOUNCE_MS);
    }

    private async runPipeline(first: boolean): Promise<void> {
        const inputs = this.inputs;
        if (!inputs) {
            return;
        }
        if (this.running) {
            this.pendingRun = true;
            return;
        }
        this.running = true;
        this.statusBarItem.text = '$(sync~spin) Auto-transform';
        const abort = new AbortController();
        this.abort = abort;
        // Includes added since the last run are watched even if this run fails
        this.refreshWatchedFiles(inputs);

        try {
            const result = await transformAndValidate(
                { ...inputs, enableTracing: getSettings().tracing, signal: abort.signal }, getValidationContext()
            );
            if (abort.signal.aborted) {
                return;
            }
            // The first run opens the output; later runs update it without taking focus
            await presentTransformResult(result, false, first);

            this.diagnostics.clear();
            if (!result.isUbl || !result.validationResult) {
                this.statusBarItem.text = '$(sync) Auto-transform (not UBL)';
                this.statusBarItem.tooltip = 'The output is not a UBL document, so it is not validated. Click to stop auto-transform.';
                return;
            }

            // Group problems by the stylesheet file that produced the element
            const byFile = new Map<string, vscode.Diagnostic[]>();
            for (const issue of result.tracedIssues ?? result.validationResult.issues) {
                const traced = issue as { xsltSourceFile?: string; xsltSourceLine?: number; xsltEnclosing?: boolean };
                const file = traced.xsltSourceFile ?? inputs.xsltStylesheet;
                const line = traced.xsltSourceFile ? traced.xsltSourceLine ?? 1 : 1;
                const where = traced.xsltSourceFile
                    ? traced.xsltEnclosing ? `output line ${issue.line}, in an element made inside this one` : `output line ${issue.line}`
                    : `output line ${issue.line}, not traced to a stylesheet line`;
                const diagnostic = toDiagnostic({ ...issue, column: 0, message: `${issue.message} (${where})` }, line);
                const list = byFile.get(file) ?? [];
                list.push(diagnostic);
                byFile.set(file, list);
            }
            for (const [file, list] of byFile) {
                this.diagnostics.set(vscode.Uri.file(file), list);
            }

            const { errors, warnings } = countBySeverity(result.validationResult.issues);
            const notRun = result.validationResult.checks.some(c => c.passed === null) || result.validationResult.toolErrors.length > 0;
            this.statusBarItem.text = errors > 0 || warnings > 0
                ? `$(alert) Auto-transform: ${[errors ? `${errors} error${errors !== 1 ? 's' : ''}` : '', warnings ? `${warnings} warning${warnings !== 1 ? 's' : ''}` : ''].filter(Boolean).join(', ')}`
                : notRun ? '$(warning) Auto-transform: some checks did not run' : '$(pass) Auto-transform: valid';
            this.statusBarItem.tooltip = [
                ...result.validationResult.checks.map(c => `${c.label}: ${c.passed === null ? 'did not run' : c.passed ? 'passed' : 'failed'}`),
                ...result.validationResult.toolErrors,
                'Click to stop auto-transform.',
            ].join('\n');
        } catch (error: any) {
            if (abort.signal.aborted) {
                return;
            }
            this.diagnostics.clear();
            this.statusBarItem.text = '$(error) Auto-transform: transform failed';
            const summary = error instanceof JavaToolError ? describeToolError(error) : error.message;
            this.statusBarItem.tooltip = `${summary}\nClick to stop auto-transform.`;
            this.reportTransformErrors(error, summary, inputs.xsltStylesheet);
        } finally {
            this.running = false;
            if (this.abort === abort) {
                this.abort = undefined;
            }
        }
        if (this.pendingRun && this.inputs) {
            this.pendingRun = false;
            await this.runPipeline(false);
        }
    }

    /** Shows stylesheet compile/runtime errors as problems on the reported lines. */
    private reportTransformErrors(error: any, summary: string, fallbackFile: string): void {
        const lines = error instanceof JavaToolError
            ? [error.summary, ...error.details.split('\n')].filter(l => /^error: |^Transformation error/.test(l))
            : [];
        const byFile = new Map<string, vscode.Diagnostic[]>();
        const add = (file: string, line: number, message: string) => {
            const d = new vscode.Diagnostic(new vscode.Range(line, 0, line, Number.MAX_SAFE_INTEGER), message, vscode.DiagnosticSeverity.Error);
            d.source = 'xslt';
            byFile.set(file, [...(byFile.get(file) ?? []), d]);
        };
        for (const l of lines) {
            const m = l.match(/(\/[^:]+|[A-Za-z]:\\[^:]+):(\d+): (.*)/);
            if (m) {
                add(m[1], Math.max(0, parseInt(m[2], 10) - 1), m[3]);
            }
        }
        if (byFile.size === 0) {
            add(fallbackFile, 0, summary);
        }
        for (const [file, list] of byFile) {
            this.diagnostics.set(vscode.Uri.file(file), list);
        }
    }
}
