import * as path from 'path';
import * as vscode from 'vscode';
import { JavaHelper, JavaToolError, clearJavaStatusCache, resolveJavaPath } from './utils/javaRunner';
import { ValidationContext } from './validation/validator';
import { getSettings } from './config/settings';
import { RuleStore } from './rules/ruleStore';
import { ScopedDiagnostics } from './validation/scopedDiagnostics';

let extensionPath = '';
let helper: JavaHelper | undefined;
let diagnostics: ScopedDiagnostics;
let output: vscode.OutputChannel;
let ruleStore: RuleStore;

export function initServices(context: vscode.ExtensionContext): void {
    extensionPath = context.extensionPath;
    helper = new JavaHelper(extensionPath, () => resolveJavaPath(getSettings().javaPath));
    diagnostics = new ScopedDiagnostics(
        vscode.languages.createDiagnosticCollection('ubl-validation'),
        () => getSettings().problemsScope === 'visibleFiles'
    );
    output = vscode.window.createOutputChannel('UBL Validator');
    ruleStore = new RuleStore({
        storageDir: path.join(context.globalStorageUri.fsPath, 'rules'),
        extensionPath,
        helper,
        getSettings: () => getSettings().rules,
        bundledArtifactsPath: getBundledArtifactsPath(),
        log: message => output.appendLine(`[${new Date().toLocaleTimeString()}] ${message}`),
        onUpdated: results => {
            const list = results.map(r => `${r.label} ${r.to}`).join(', ');
            vscode.window.setStatusBarMessage(`$(cloud-download) Business rules updated: ${list}`, 8000);
        },
    });

    context.subscriptions.push(
        diagnostics,
        output,
        { dispose: () => helper?.dispose() },
        vscode.workspace.onDidChangeConfiguration(e => {
            if (e.affectsConfiguration('ublValidator.javaPath')) {
                clearJavaStatusCache();
                helper?.dispose();
            }
        })
    );
}

export function getHelper(): JavaHelper {
    if (!helper) {
        throw new Error('UBL Validator is not initialised');
    }
    return helper;
}

export function getBundledArtifactsPath(): string {
    return path.join(extensionPath, 'validation-artifacts');
}

export function getValidationContext(): ValidationContext {
    const s = getSettings();
    return {
        helper: getHelper(),
        bundledArtifactsPath: getBundledArtifactsPath(),
        artifactsOverridePath: s.artifactsPath,
        rules: ruleStore,
        customSchematron: s.customSchematron,
        timeoutMs: s.timeoutMs,
    };
}

export function getRuleStore(): RuleStore {
    return ruleStore;
}

export function getDiagnosticCollection(): ScopedDiagnostics {
    return diagnostics;
}

export function getOutputChannel(): vscode.OutputChannel {
    return output;
}

/** Logs xsl:message output, warnings, written files and tracing notes from a transform. */
export function logTransformMessages(result: { messages: string; writtenFiles?: string[]; traceNote?: string }): void {
    const time = `[${new Date().toLocaleTimeString()}]`;
    const relevant = result.messages.split('\n').filter(l => l.trim()).join('\n');
    if (relevant) {
        output.appendLine(`${time} Transform messages:`);
        output.appendLine(relevant);
    }
    if (result.writtenFiles?.length) {
        output.appendLine(`${time} Written with xsl:result-document:`);
        for (const f of result.writtenFiles) {
            output.appendLine(`  ${f}`);
        }
        vscode.window.setStatusBarMessage(
            `$(file-add) ${result.writtenFiles.length} secondary output${result.writtenFiles.length > 1 ? 's' : ''} written (see UBL Validator output)`, 6000
        );
    }
    if (result.traceNote) {
        output.appendLine(`${time} ${result.traceNote}`);
    }
}

/**
 * Shows an error; for Java/Saxon errors the full details go to the output
 * channel with a button to open it.
 */
export function showError(prefix: string, error: unknown): void {
    const e = error as Error;
    if (e instanceof JavaToolError && e.details) {
        output.appendLine(`[${new Date().toLocaleTimeString()}] ${prefix}: ${e.message}`);
        vscode.window.showErrorMessage(`${prefix}: ${describeToolError(e)}`, 'Show Details').then(choice => {
            if (choice) {
                output.show();
            }
        });
        return;
    }
    vscode.window.showErrorMessage(`${prefix}: ${e?.message ?? String(error)}`);
}

/**
 * The most useful one-line description of a Java/Saxon failure: the first
 * reported error, never an xsl:message the stylesheet printed before failing.
 */
export function describeToolError(e: JavaToolError): string {
    const lines = e.details.split('\n').map(l => l.trim()).filter(Boolean);
    const firstError = lines.find(l => l.startsWith('error: '));
    if (firstError) {
        return firstError.slice('error: '.length);
    }
    // "Transformation error at file:...:4: Integer division by zero" etc.
    if (e.summary && !/^Stylesheet compilation failed$/.test(e.summary)) {
        return e.summary;
    }
    return lines.find(l => !l.startsWith('message: ') && !l.startsWith('warning: ')) ?? e.summary;
}

// ─── Last transform output tab (reused by later transforms) ───────────

let lastOutputUri: vscode.Uri | undefined;

export function setLastOutputUri(uri: vscode.Uri | undefined): void {
    lastOutputUri = uri;
}

export function getLastOutputUri(): vscode.Uri | undefined {
    return lastOutputUri;
}
