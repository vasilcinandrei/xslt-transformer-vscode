import * as vscode from 'vscode';
import { createTransformCommand } from './commands/transformCommand';
import { createValidateCommand } from './commands/validateCommand';
import { createShowMappingCommand } from './commands/showMappingCommand';
import { initConfigCommand } from './commands/initConfigCommand';
import { showValidatorInfo, showBusinessRules, updateBusinessRules, downloadAllBusinessRules } from './commands/infoCommand';
import { TraceCodeActionProvider } from './analysis/codeActionProvider';
import { ActionLensProvider } from './analysis/actionLensProvider';
import { StatusBarActions } from './analysis/statusBarActions';
import { AutoValidator } from './validation/autoValidator';
import { WatchManager } from './watch/watchManager';
import { PeppolViewProvider } from './peppol/peppolView';
import { UblPreview } from './preview/previewPanel';
import { MappingPanel } from './webview/mappingPanel';
import { checkJava, javaRequirementError, resolveJavaPath } from './utils/javaRunner';
import { getSettings } from './config/settings';
import { initServices } from './services';
import { editStylesheetParameters, isXsltDocument } from './commands/inputPicker';
import { detectUblDocumentFromContent } from './validation/documentDetector';

export function activate(context: vscode.ExtensionContext) {
    initServices(context);

    const autoValidator = new AutoValidator();
    const watchManager = new WatchManager(context);
    const peppolView = new PeppolViewProvider();
    const preview = new UblPreview(context.extensionUri);
    context.subscriptions.push(
        autoValidator,
        watchManager,
        peppolView,
        preview,
        vscode.window.registerWebviewViewProvider(PeppolViewProvider.viewId, peppolView)
    );

    const register = (id: string, fn: (...args: any[]) => unknown) =>
        context.subscriptions.push(vscode.commands.registerCommand(id, fn));
    const onValidated = autoValidator.record.bind(autoValidator);

    register('xslt-transformer.transform', createTransformCommand(context));
    register('xslt-transformer.validateUbl', createValidateCommand('full', onValidated));
    register('xslt-transformer.validateUblXsd', createValidateCommand('xsd-only', onValidated));
    register('xslt-transformer.validateUblBusinessRules', createValidateCommand('business-rules-only', onValidated));
    register('xslt-transformer.startWatch', () => watchManager.start());
    register('xslt-transformer.stopWatch', () => watchManager.stop());
    register('xslt-transformer.showMapping', createShowMappingCommand(context));
    register('xslt-transformer.initConfig', initConfigCommand);
    register('xslt-transformer.setParameters', () => editStylesheetParameters(context));
    register('xslt-transformer.showInfo', showValidatorInfo);
    register('xslt-transformer.peppolCheck', async () => {
        await vscode.commands.executeCommand(`${PeppolViewProvider.viewId}.focus`);
        peppolView.refresh();
    });
    register('xslt-transformer.showPreview', () => preview.show());
    register('xslt-transformer._previewText', () => preview.lastRenderedText);
    // For the demo recordings: drive the webviews without a mouse
    register('xslt-transformer._previewShowTab', (tab: 'doc' | 'att') => preview.showTab(tab));
    register('xslt-transformer._mappingSelectFirstProblem', () => MappingPanel.selectFirstProblem());
    // For the end-to-end tests: what the Peppol panel currently shows
    register('xslt-transformer._peppolViewText', () => peppolView.lastRenderedText);
    register('xslt-transformer.showRules', showBusinessRules);
    register('xslt-transformer.updateRules', updateBusinessRules);
    register('xslt-transformer.downloadAllRules', downloadAllBusinessRules);

    const lenses = new ActionLensProvider(() => watchManager.isWatching);
    const statusActions = new StatusBarActions(() => watchManager.isWatching);
    watchManager.onDidChangeState(() => {
        lenses.refresh();
        statusActions.refresh();
    });
    context.subscriptions.push(
        lenses,
        statusActions,
        vscode.languages.registerCodeLensProvider(
            [{ language: 'xml' }, { language: 'xsl' }, { pattern: '**/*.{xsl,xslt}' }], lenses
        )
    );

    const xmlSelector: vscode.DocumentSelector = [{ language: 'xml' }];
    context.subscriptions.push(
        vscode.languages.registerCodeActionsProvider(
            xmlSelector,
            new TraceCodeActionProvider(),
            { providedCodeActionKinds: TraceCodeActionProvider.providedCodeActionKinds }
        )
    );

    // "Is the active editor a UBL document?" drives which title bar buttons show
    let contextTimer: NodeJS.Timeout | undefined;
    const updateContext = () => {
        const doc = vscode.window.activeTextEditor?.document;
        const isUbl = !!doc && (doc.languageId === 'xml' || /\.xml$/i.test(doc.uri.path)) && !!detectUblDocumentFromContent(doc.getText());
        vscode.commands.executeCommand('setContext', 'ublValidator.isUbl', isUbl);
        statusActions.refresh();
        if (doc && (isUbl || isXsltDocument(doc))) {
            void warnIfJavaMissing();
        }
    };
    context.subscriptions.push(
        vscode.window.onDidChangeActiveTextEditor(updateContext),
        vscode.workspace.onDidChangeTextDocument(e => {
            if (e.document === vscode.window.activeTextEditor?.document) {
                if (contextTimer) {
                    clearTimeout(contextTimer);
                }
                contextTimer = setTimeout(updateContext, 300);
            }
        }),
        { dispose: () => contextTimer && clearTimeout(contextTimer) }
    );
    updateContext();
}

let javaWarned = false;

/**
 * Warns once per session, and only when a UBL document or stylesheet is
 * open, that no usable Java was found (with "Don't Show Again").
 */
async function warnIfJavaMissing(): Promise<void> {
    const cfg = vscode.workspace.getConfiguration('ublValidator');
    if (javaWarned || !cfg.get<boolean>('showJavaWarning', true)) {
        return;
    }
    javaWarned = true;
    const javaPath = await resolveJavaPath(getSettings().javaPath);
    const problem = javaRequirementError(javaPath, await checkJava(javaPath));
    if (!problem) {
        return;
    }
    const choice = await vscode.window.showWarningMessage(problem, 'Install Java', 'Set Java Path', "Don't Show Again");
    if (choice === 'Install Java') {
        vscode.env.openExternal(vscode.Uri.parse('https://adoptium.net/'));
    } else if (choice === 'Set Java Path') {
        vscode.commands.executeCommand('workbench.action.openSettings', 'ublValidator.javaPath');
    } else if (choice === "Don't Show Again") {
        await cfg.update('showJavaWarning', false, vscode.ConfigurationTarget.Global);
    }
}

export function deactivate() {}
