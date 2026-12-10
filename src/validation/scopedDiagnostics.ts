import * as vscode from 'vscode';

/** The part of a diagnostic collection the validator writes to. */
export interface DiagnosticSink {
    set(uri: vscode.Uri, diagnostics: readonly vscode.Diagnostic[]): void;
    delete(uri: vscode.Uri): void;
}

/**
 * Keeps every document's problems but publishes only those of documents
 * shown in an editor, so the Problems panel lists the file being looked at
 * instead of every invoice validated this session. Switching back to a tab
 * shows its problems again without re-validating.
 */
export class ScopedDiagnostics implements DiagnosticSink, vscode.Disposable {
    private readonly stored = new Map<string, { uri: vscode.Uri; diagnostics: readonly vscode.Diagnostic[] }>();
    private readonly shown = new Set<string>();
    private readonly subscriptions: vscode.Disposable[];

    constructor(
        private readonly inner: vscode.DiagnosticCollection,
        private readonly visibleOnly: () => boolean
    ) {
        this.subscriptions = [
            vscode.window.onDidChangeVisibleTextEditors(() => this.refresh()),
            vscode.workspace.onDidChangeConfiguration(e => {
                if (e.affectsConfiguration('ublValidator.problems')) {
                    this.refresh();
                }
            }),
        ];
    }

    set(uri: vscode.Uri, diagnostics: readonly vscode.Diagnostic[]): void {
        this.stored.set(uri.toString(), { uri, diagnostics });
        if (this.shown.has(uri.toString())) {
            this.inner.set(uri, diagnostics);
        }
        this.refresh();
    }

    delete(uri: vscode.Uri): void {
        const key = uri.toString();
        this.stored.delete(key);
        this.shown.delete(key);
        this.inner.delete(uri);
    }

    /** Publishes the problems of visible documents and hides the rest. */
    refresh(): void {
        const all = !this.visibleOnly();
        const visible = new Set(vscode.window.visibleTextEditors.map(e => e.document.uri.toString()));
        for (const [key, entry] of this.stored) {
            if (all || visible.has(key)) {
                if (!this.shown.has(key)) {
                    this.inner.set(entry.uri, entry.diagnostics);
                    this.shown.add(key);
                }
            } else if (this.shown.has(key)) {
                this.inner.delete(entry.uri);
                this.shown.delete(key);
            }
        }
    }

    dispose(): void {
        this.subscriptions.forEach(s => s.dispose());
        this.inner.dispose();
    }
}
