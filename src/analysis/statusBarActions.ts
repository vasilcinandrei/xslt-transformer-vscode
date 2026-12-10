import * as vscode from 'vscode';
import { DocumentAction, actionsFor } from './actionLensProvider';

/**
 * The main actions as text buttons in the status bar, next to the UBL
 * status, for the active UBL document or stylesheet. Unlike the text links
 * at the top of the file they stay visible while scrolling.
 * Setting: ublValidator.statusBarActions.
 */
export class StatusBarActions implements vscode.Disposable {
    private readonly items: vscode.StatusBarItem[] = [];
    private readonly disposables: vscode.Disposable[] = [];

    constructor(private readonly isWatching: () => boolean) {
        this.disposables.push(
            vscode.window.onDidChangeActiveTextEditor(() => this.refresh()),
            vscode.workspace.onDidChangeConfiguration(e => {
                if (e.affectsConfiguration('ublValidator.statusBarActions')) {
                    this.refresh();
                }
            })
        );
        this.refresh();
    }

    /** Call when the active document's kind may have changed or watch mode starts or stops. */
    refresh(): void {
        const doc = vscode.window.activeTextEditor?.document;
        const enabled = vscode.workspace.getConfiguration('ublValidator').get<boolean>('statusBarActions', true);
        // While auto-transform is on, its own status item stops it when clicked
        const actions = doc && enabled
            ? actionsFor(doc, this.isWatching()).filter(a => a.command !== 'xslt-transformer.stopWatch')
            : [];
        actions.forEach((action, i) => this.show(i, action));
        for (let i = actions.length; i < this.items.length; i++) {
            this.items[i].hide();
        }
    }

    private show(i: number, action: DocumentAction): void {
        if (!this.items[i]) {
            // Just right of the "UBL: 2 errors" status (priority 50)
            this.items[i] = vscode.window.createStatusBarItem(`ublValidator.action${i}`, vscode.StatusBarAlignment.Left, 49 - i);
            this.items[i].name = 'UBL Validator actions';
        }
        const item = this.items[i];
        item.text = `$(${action.icon}) ${action.title}`;
        item.tooltip = action.tooltip;
        item.command = action.command;
        item.show();
    }

    dispose(): void {
        this.items.forEach(i => i.dispose());
        this.disposables.forEach(d => d.dispose());
    }
}
