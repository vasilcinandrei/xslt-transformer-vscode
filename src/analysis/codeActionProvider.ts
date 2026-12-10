import * as vscode from 'vscode';

/**
 * Quick Fix on transform-output problems that are traced to the stylesheet:
 * jump to the XSLT line that produced the element.
 */
export class TraceCodeActionProvider implements vscode.CodeActionProvider {
    public static readonly providedCodeActionKinds = [
        vscode.CodeActionKind.QuickFix,
    ];

    provideCodeActions(
        _document: vscode.TextDocument,
        _range: vscode.Range,
        context: vscode.CodeActionContext,
    ): vscode.CodeAction[] {
        const actions: vscode.CodeAction[] = [];
        for (const diagnostic of context.diagnostics) {
            const related = diagnostic.relatedInformation?.[0];
            if (!diagnostic.source?.startsWith('ubl-') || !related) {
                continue;
            }
            const action = new vscode.CodeAction(
                `Go to the XSLT line that produced this (${vscode.workspace.asRelativePath(related.location.uri)}:${related.location.range.start.line + 1})`,
                vscode.CodeActionKind.QuickFix
            );
            action.command = {
                command: 'vscode.open',
                title: 'Open XSLT',
                arguments: [related.location.uri, { selection: related.location.range }],
            };
            action.diagnostics = [diagnostic];
            action.isPreferred = true;
            actions.push(action);
        }
        return actions;
    }
}
