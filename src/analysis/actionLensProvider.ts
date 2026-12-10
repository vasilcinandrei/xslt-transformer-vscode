import * as vscode from 'vscode';
import { detectUblDocumentFromContent } from '../validation/documentDetector';
import { isXsltDocument } from '../commands/inputPicker';

export interface DocumentAction {
    title: string;
    icon: string;
    command: string;
    tooltip: string;
}

/** The main actions for a document; shared by the text links and the status bar buttons. */
export function actionsFor(document: vscode.TextDocument, watching: boolean): DocumentAction[] {
    if (isXsltDocument(document)) {
        return [
            { title: 'Transform', icon: 'play', command: 'xslt-transformer.transform', tooltip: 'Run this stylesheet on an input XML and validate the output' },
            watching
                ? { title: 'Stop auto-transform', icon: 'debug-stop', command: 'xslt-transformer.stopWatch', tooltip: 'Stop transforming on every save' }
                : { title: 'Auto-transform', icon: 'sync', command: 'xslt-transformer.startWatch', tooltip: 'Transform and validate again every time this stylesheet, its includes or the input XML are saved' },
        ];
    }
    if (detectUblDocumentFromContent(document.getText())) {
        return [
            { title: 'Validate', icon: 'check', command: 'xslt-transformer.validateUbl', tooltip: 'Check against the UBL schema and the business rules for this document' },
            { title: 'Preview', icon: 'open-preview', command: 'xslt-transformer.showPreview', tooltip: 'Show the document as an invoice, with its attachments' },
            { title: 'Check Peppol', icon: 'globe', command: 'xslt-transformer.peppolCheck', tooltip: 'Check the sender and receiver on the Peppol network' },
        ];
    }
    return [];
}

/**
 * The main actions as plain words at the top of UBL documents ("Validate ·
 * Preview · Check Peppol") and stylesheets ("Transform · Auto-transform"), so they are
 * visible by name and not only as title bar icons. Deliberately few and
 * without icons; everything else is in the Command Palette.
 * Setting: ublValidator.codeLens.
 */
export class ActionLensProvider implements vscode.CodeLensProvider, vscode.Disposable {
    private readonly changed = new vscode.EventEmitter<void>();
    readonly onDidChangeCodeLenses = this.changed.event;
    private readonly disposables: vscode.Disposable[] = [this.changed];

    constructor(private readonly isWatching: () => boolean) {
        this.disposables.push(vscode.workspace.onDidChangeConfiguration(e => {
            if (e.affectsConfiguration('ublValidator.codeLens')) {
                this.changed.fire();
            }
        }));
    }

    /** Call when watch mode starts or stops. */
    refresh(): void {
        this.changed.fire();
    }

    provideCodeLenses(document: vscode.TextDocument): vscode.CodeLens[] {
        if (!vscode.workspace.getConfiguration('ublValidator').get<boolean>('codeLens', true)) {
            return [];
        }
        const top = new vscode.Range(0, 0, 0, 0);
        return actionsFor(document, this.isWatching()).map(a =>
            new vscode.CodeLens(top, { title: a.title, command: a.command, tooltip: a.tooltip }));
    }

    dispose(): void {
        for (const d of this.disposables) {
            d.dispose();
        }
    }
}
