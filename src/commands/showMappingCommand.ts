import * as vscode from 'vscode';
import { transformAndValidate } from '../pipeline/transformAndValidate';
import { MappingPanel } from '../webview/mappingPanel';
import { getValidationContext, logTransformMessages, showError } from '../services';
import { pickTransformInputs } from './inputPicker';

export function createShowMappingCommand(context: vscode.ExtensionContext): () => Promise<void> {
    return async () => {
        const inputs = await pickTransformInputs(context);
        if (!inputs) {
            return;
        }

        await vscode.window.withProgress({
            location: vscode.ProgressLocation.Notification,
            title: 'Building XSLT → output mapping',
            cancellable: true,
        }, async (progress, token) => {
            const abort = new AbortController();
            const sub = token.onCancellationRequested(() => abort.abort());
            try {
                const result = await transformAndValidate({
                    ...inputs,
                    enableTracing: true,
                    traceAlways: true,
                    onProgress: (message) => progress.report({ message }),
                    signal: abort.signal,
                }, getValidationContext());
                logTransformMessages(result);

                MappingPanel.createOrShow({
                    stylesheetFiles: result.stylesheetFiles,
                    outputXml: result.output,
                    traceEntries: result.traceEntries ?? [],
                    outputElements: result.outputElements ?? [],
                    validationIssues: result.tracedIssues ?? result.validationResult?.issues ?? [],
                    traceNote: result.traceNote,
                });
            } catch (error) {
                if (abort.signal.aborted) {
                    return;
                }
                showError('Mapping view failed', error);
            } finally {
                sub.dispose();
            }
        });
    };
}
