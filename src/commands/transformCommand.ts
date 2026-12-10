import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { transformAndValidate, PipelineOptions, TransformResult } from '../pipeline/transformAndValidate';
import { reportDiagnostics, showSummaryNotification } from '../validation/diagnosticsReporter';
import {
    getDiagnosticCollection, getLastOutputUri, getValidationContext, logTransformMessages,
    setLastOutputUri, showError,
} from '../services';
import { pickTransformInputs } from './inputPicker';
import { getSettings } from '../config/settings';

/** Picks an editor language for transform output from its content. */
export function guessOutputLanguage(content: string): string {
    const head = content.replace(/^\uFEFF/, '').trimStart();
    if (/^<!DOCTYPE\s+html|^<html[\s>]/i.test(head)) {
        return 'html';
    }
    if (head.startsWith('<')) {
        return 'xml';
    }
    if (/^[{[]/.test(head)) {
        try {
            JSON.parse(head);
            return 'json';
        } catch {
            // not JSON
        }
    }
    return 'plaintext';
}

const EXTENSIONS: Record<string, string> = { xml: '.xml', html: '.html', json: '.json', plaintext: '.txt' };

/**
 * Untitled document named after the stylesheet ("to-invoice.output.xml" next
 * to it), so the tab and the Problems panel show a real name and Save
 * suggests that file.
 */
function outputUri(stylesheet: string, language: string): vscode.Uri {
    const base = path.join(path.dirname(stylesheet), `${path.basename(stylesheet, path.extname(stylesheet))}.output`);
    let candidate = base + EXTENSIONS[language];
    for (let n = 2; fs.existsSync(candidate); n++) {
        candidate = `${base}-${n}${EXTENSIONS[language]}`;
    }
    return vscode.Uri.file(candidate).with({ scheme: 'untitled' });
}

/**
 * Shows transform output, reusing the previous output tab when it is still
 * open instead of piling up untitled documents.
 */
export async function showTransformOutput(content: string, reveal = true, stylesheet?: string): Promise<vscode.TextDocument> {
    const previous = getLastOutputUri();
    const language = guessOutputLanguage(content);
    let doc = previous && vscode.workspace.textDocuments.find(
        d => d.uri.toString() === previous.toString() && !d.isClosed
    );
    // Output of another stylesheet gets its own tab
    if (doc && stylesheet && doc.uri.scheme === 'untitled' && !path.basename(doc.uri.path).startsWith(`${path.basename(stylesheet, path.extname(stylesheet))}.output`)) {
        doc = undefined;
    }
    if (doc) {
        if (doc.getText() !== content) {
            const edit = new vscode.WorkspaceEdit();
            edit.replace(doc.uri, new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length)), content);
            await vscode.workspace.applyEdit(edit);
        }
        if (doc.languageId !== language) {
            doc = await vscode.languages.setTextDocumentLanguage(doc, language);
        }
    } else if (stylesheet) {
        doc = await vscode.workspace.openTextDocument(outputUri(stylesheet, language));
        const edit = new vscode.WorkspaceEdit();
        edit.insert(doc.uri, new vscode.Position(0, 0), content);
        await vscode.workspace.applyEdit(edit);
        if (doc.languageId !== language) {
            doc = await vscode.languages.setTextDocumentLanguage(doc, language);
        }
    } else {
        doc = await vscode.workspace.openTextDocument({ content, language });
    }
    setLastOutputUri(doc.uri);
    if (reveal) {
        await vscode.window.showTextDocument(doc, { preview: false });
    }
    return doc;
}

/** Displays a traced pipeline result in the output tab with its problems. */
export async function presentTransformResult(
    result: TransformResult,
    notify = true,
    reveal = true
): Promise<vscode.TextDocument> {
    logTransformMessages(result);
    const outputDoc = await showTransformOutput(result.output, reveal, result.stylesheetFiles[0]);
    const collection = getDiagnosticCollection();

    if (!result.isUbl || !result.validationResult) {
        collection.delete(outputDoc.uri);
        if (notify) {
            vscode.window.setStatusBarMessage('$(check) Transform complete — output is not a UBL document, validation skipped', 5000);
        }
        return outputDoc;
    }

    reportDiagnostics(collection, outputDoc.uri, result.tracedIssues ?? result.validationResult.issues);
    if (notify) {
        showSummaryNotification(result.validationResult);
    }
    return outputDoc;
}

export function createTransformCommand(context: vscode.ExtensionContext): () => Promise<void> {
    return async () => {
        const inputs = await pickTransformInputs(context);
        if (!inputs) {
            return;
        }

        const options: PipelineOptions = { ...inputs, enableTracing: getSettings().tracing };

        await vscode.window.withProgress({
            location: vscode.ProgressLocation.Notification,
            title: 'XSLT',
            cancellable: true,
        }, async (progress, token) => {
            const abort = new AbortController();
            const sub = token.onCancellationRequested(() => abort.abort());
            try {
                const result = await transformAndValidate(
                    { ...options, onProgress: message => progress.report({ message }), signal: abort.signal },
                    getValidationContext()
                );
                await presentTransformResult(result);
            } catch (error) {
                if (abort.signal.aborted) {
                    return;
                }
                showError('Transformation failed', error);
            } finally {
                sub.dispose();
            }
        });
    };
}
