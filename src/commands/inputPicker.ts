import * as fs from 'fs';
import * as path from 'path';
import { pathToFileURL } from 'url';
import * as vscode from 'vscode';
import { findConfigFile, loadConfig, pickProfile, profilesFor, ResolvedProfile } from '../config/projectConfig';
import { ValidationScope } from '../validation/types';
import { collectStylesheetModules, XSLT_NS } from '../tracing/xsltTracer';
import { scanStartTags, getAttribute } from '../tracing/xmlTokenizer';
import { readXmlFile } from '../utils/xmlText';

const LAST_INPUT_KEY = 'ublValidator.lastInputByStylesheet';
const LAST_STYLESHEET_KEY = 'ublValidator.lastStylesheetByInput';
const PARAMETERS_KEY = 'ublValidator.parametersByStylesheet';

export interface TransformInputs {
    sourceXml: string;
    xsltStylesheet: string;
    validationScope: ValidationScope;
    parameters?: Record<string, string>;
    initialTemplate?: string;
    initialMode?: string;
    /** Base URI for relative xsl:result-document hrefs */
    baseOutputUri?: string;
}

export function isXsltDocument(doc: vscode.TextDocument): boolean {
    return doc.uri.scheme === 'file' &&
        (doc.languageId === 'xsl' || doc.languageId === 'xslt' || /\.(xsl|xslt)$/i.test(doc.uri.fsPath));
}

function isXmlInputDocument(doc: vscode.TextDocument): boolean {
    return doc.uri.scheme === 'file' && !isXsltDocument(doc) && (doc.languageId === 'xml' || /\.xml$/i.test(doc.uri.fsPath));
}

/**
 * Resolves the stylesheet, input XML and run options for a transform:
 * 1. a .ublproject.json profile that uses the active file (as stylesheet or input), else
 * 2. the XSLT in the active editor (asks for the input XML), else
 * 3. the XML in the active editor (asks for the stylesheet), else
 * 4. a profile from .ublproject.json, else
 * 5. file pickers.
 * Each side defaults to the file last used with the other one. Unsaved
 * changes to the stylesheet, its includes and the input are saved first.
 */
export async function pickTransformInputs(context: vscode.ExtensionContext): Promise<TransformInputs | undefined> {
    const inputs = await resolveInputs(context);
    if (!inputs) {
        return undefined;
    }
    await saveDirty([inputs.sourceXml, ...collectStylesheetModules(inputs.xsltStylesheet)]);
    if (!inputs.initialTemplate && usesOnlyInitialTemplate(inputs.xsltStylesheet)) {
        inputs.initialTemplate = 'xsl:initial-template';
    }
    const parameters = await completeParameters(context, inputs.xsltStylesheet, inputs.parameters);
    if (!parameters) {
        return undefined;
    }
    return { ...inputs, parameters };
}

async function resolveInputs(context: vscode.ExtensionContext): Promise<TransformInputs | undefined> {
    const active = vscode.window.activeTextEditor?.document;
    const activeFile = active?.uri.scheme === 'file' ? active.uri.fsPath : undefined;

    let configPath: string | null = null;
    try {
        configPath = findConfigFile(active?.uri);
        if (configPath && activeFile) {
            const matching = profilesFor(configPath, activeFile);
            if (matching.length > 0) {
                const profile = await pickProfile(matching, loadConfig(configPath).defaultProfile);
                return profile && fromProfile(profile);
            }
        }
    } catch (error: any) {
        vscode.window.showErrorMessage(`Error loading .ublproject.json: ${error.message}`, 'Open File').then(choice => {
            if (choice && configPath) {
                vscode.window.showTextDocument(vscode.Uri.file(configPath));
            }
        });
        return undefined;
    }

    if (active && isXsltDocument(active)) {
        const sourceXml = await pickInputXml(context, active.uri.fsPath);
        return sourceXml ? { sourceXml, xsltStylesheet: active.uri.fsPath, validationScope: 'full' } : undefined;
    }

    if (active && isXmlInputDocument(active)) {
        const xsltStylesheet = await pickStylesheet(context, active.uri.fsPath);
        if (!xsltStylesheet) {
            return undefined;
        }
        await remember(context, LAST_INPUT_KEY, xsltStylesheet, active.uri.fsPath);
        return { sourceXml: active.uri.fsPath, xsltStylesheet, validationScope: 'full' };
    }

    if (configPath) {
        const profile = await pickProfile(profilesFor(configPath), loadConfig(configPath).defaultProfile);
        if (!profile) {
            vscode.window.showWarningMessage('No enabled profiles in .ublproject.json');
            return undefined;
        }
        return fromProfile(profile);
    }

    const xslFiles = await vscode.window.showOpenDialog({
        canSelectMany: false,
        openLabel: 'Select XSL/XSLT Stylesheet',
        filters: { 'XSL Files': ['xsl', 'xslt'], 'All Files': ['*'] },
    });
    if (!xslFiles || xslFiles.length === 0) {
        return undefined;
    }
    const xsltStylesheet = xslFiles[0].fsPath;
    const sourceXml = await pickInputXml(context, xsltStylesheet);
    return sourceXml ? { sourceXml, xsltStylesheet, validationScope: 'full' } : undefined;
}

function fromProfile(p: ResolvedProfile): TransformInputs | undefined {
    for (const f of [p.xsltStylesheet, p.sourceXml]) {
        if (!fs.existsSync(f)) {
            vscode.window.showErrorMessage(`Profile "${p.name}" in .ublproject.json: file not found: ${f}`);
            return undefined;
        }
    }
    return {
        sourceXml: p.sourceXml,
        xsltStylesheet: p.xsltStylesheet,
        validationScope: p.validationScope,
        parameters: p.parameters,
        initialTemplate: p.initialTemplate,
        initialMode: p.initialMode,
        baseOutputUri: p.outputDir ? pathToFileURL(path.join(p.outputDir, 'output.xml')).toString() : undefined,
    };
}

async function saveDirty(files: string[]): Promise<void> {
    const wanted = new Set(files.map(f => path.resolve(f)));
    for (const doc of vscode.workspace.textDocuments) {
        if (doc.isDirty && doc.uri.scheme === 'file' && wanted.has(path.resolve(doc.uri.fsPath))) {
            await doc.save();
        }
    }
}

export interface StylesheetParam {
    name: string;
    required: boolean;
    /** The select attribute or content of the declaration, for display */
    defaultValue?: string;
}

/** Top-level xsl:param declarations of a stylesheet and its includes. */
export function stylesheetParameters(xsltPath: string): StylesheetParam[] {
    const params: StylesheetParam[] = [];
    for (const file of collectStylesheetModules(xsltPath)) {
        let content: string;
        try {
            content = readXmlFile(file);
        } catch {
            continue;
        }
        for (const tag of scanStartTags(content)) {
            if (tag.namespace === XSLT_NS && tag.localName === 'param' && tag.ancestors.length === 1) {
                const name = getAttribute(tag, 'name')?.value;
                if (name && !params.some(p => p.name === name)) {
                    const required = getAttribute(tag, 'required')?.value;
                    params.push({
                        name,
                        required: required === 'yes' || required === 'true' || required === '1',
                        defaultValue: getAttribute(tag, 'select')?.value,
                    });
                }
            }
        }
    }
    return params;
}

/**
 * True for a stylesheet that starts from xsl:initial-template and has no
 * match templates (applying templates to the input would only produce the
 * built-in text output).
 */
export function usesOnlyInitialTemplate(xsltPath: string): boolean {
    let hasInitial = false;
    for (const file of collectStylesheetModules(xsltPath)) {
        let content: string;
        try {
            content = readXmlFile(file);
        } catch {
            continue;
        }
        for (const tag of scanStartTags(content)) {
            if (tag.namespace === XSLT_NS && tag.localName === 'template' && tag.ancestors.length === 1) {
                if (getAttribute(tag, 'match')) {
                    return false;
                }
                if (getAttribute(tag, 'name')?.value === 'xsl:initial-template') {
                    hasInitial = true;
                }
            }
        }
    }
    return hasInitial;
}

/**
 * Adds the values remembered for this stylesheet and asks for required
 * parameters that still have no value. Undefined when the user cancels.
 */
async function completeParameters(
    context: vscode.ExtensionContext,
    xsltPath: string,
    given: Record<string, string> | undefined
): Promise<Record<string, string> | undefined> {
    const all = context.workspaceState.get<Record<string, Record<string, string>>>(PARAMETERS_KEY, {});
    const values = { ...(all[xsltPath] ?? {}), ...(given ?? {}) };
    let asked = false;
    for (const p of stylesheetParameters(xsltPath)) {
        if (p.required && values[p.name] === undefined) {
            const value = await vscode.window.showInputBox({
                title: `Required stylesheet parameter: ${p.name}`,
                prompt: `${path.basename(xsltPath)} needs a value for $${p.name}. It is remembered for this stylesheet (change it with "UBL Validator: Set Stylesheet Parameters").`,
                ignoreFocusOut: true,
            });
            if (value === undefined) {
                return undefined;
            }
            values[p.name] = value;
            asked = true;
        }
    }
    if (asked && !given) {
        await context.workspaceState.update(PARAMETERS_KEY, { ...all, [xsltPath]: values });
    }
    return values;
}

/** Lets the user view and edit the parameter values remembered for a stylesheet. */
export async function editStylesheetParameters(context: vscode.ExtensionContext): Promise<void> {
    const active = vscode.window.activeTextEditor?.document;
    let xsltPath = active && isXsltDocument(active) ? active.uri.fsPath : undefined;
    if (!xsltPath) {
        const files = await vscode.window.showOpenDialog({
            canSelectMany: false, openLabel: 'Select Stylesheet', filters: { 'XSL Files': ['xsl', 'xslt'] },
        });
        xsltPath = files?.[0]?.fsPath;
    }
    if (!xsltPath) {
        return;
    }
    const all = context.workspaceState.get<Record<string, Record<string, string>>>(PARAMETERS_KEY, {});
    const values = { ...(all[xsltPath] ?? {}) };
    const declared = stylesheetParameters(xsltPath);
    if (declared.length === 0) {
        vscode.window.showInformationMessage(`${path.basename(xsltPath)} declares no top-level xsl:param.`);
        return;
    }
    for (;;) {
        type Item = vscode.QuickPickItem & { param?: StylesheetParam };
        const items: Item[] = declared.map(p => ({
            label: `$${p.name}`,
            description: values[p.name] !== undefined ? `= ${values[p.name]}` : p.required ? 'required, not set' : 'default',
            detail: p.defaultValue ? `Default: ${p.defaultValue}` : undefined,
            param: p,
        }));
        items.push({ label: '$(check) Done' });
        const pick = await vscode.window.showQuickPick(items, {
            title: `Parameters for ${path.basename(xsltPath)}`,
            placeHolder: 'Pick a parameter to set its value',
        });
        if (!pick?.param) {
            break;
        }
        const value = await vscode.window.showInputBox({
            title: `$${pick.param.name}`,
            value: values[pick.param.name] ?? '',
            prompt: 'Leave empty to use the stylesheet default',
        });
        if (value === undefined) {
            continue;
        }
        if (value === '' && !pick.param.required) {
            delete values[pick.param.name];
        } else {
            values[pick.param.name] = value;
        }
    }
    await context.workspaceState.update(PARAMETERS_KEY, { ...all, [xsltPath]: values });
}

async function pickInputXml(context: vscode.ExtensionContext, xsltPath: string): Promise<string | undefined> {
    const remembered = context.workspaceState.get<Record<string, string>>(LAST_INPUT_KEY, {});
    const last = remembered[xsltPath];

    type Item = vscode.QuickPickItem & { filePath?: string };
    const items: Item[] = [];
    if (last && fs.existsSync(last)) {
        items.push({ label: `$(history) ${path.basename(last)}`, description: 'last used', detail: vscode.workspace.asRelativePath(last), filePath: last });
    }
    for (const doc of vscode.workspace.textDocuments) {
        if (doc.uri.scheme === 'file' && doc.languageId === 'xml' && !isXsltDocument(doc) && doc.uri.fsPath !== last) {
            items.push({ label: `$(file) ${path.basename(doc.uri.fsPath)}`, description: 'open', detail: vscode.workspace.asRelativePath(doc.uri), filePath: doc.uri.fsPath });
        }
    }

    let chosen: string | undefined;
    if (items.length > 0) {
        items.push({ label: '$(folder-opened) Browse...' });
        const pick = await vscode.window.showQuickPick(items, {
            placeHolder: `Input XML for ${path.basename(xsltPath)}`,
        });
        if (!pick) {
            return undefined;
        }
        chosen = pick.filePath;
    }

    if (!chosen) {
        const xmlFiles = await vscode.window.showOpenDialog({
            canSelectMany: false,
            openLabel: 'Select XML Input File',
            filters: { 'XML Files': ['xml'], 'All Files': ['*'] },
        });
        if (!xmlFiles || xmlFiles.length === 0) {
            return undefined;
        }
        chosen = xmlFiles[0].fsPath;
    }

    await context.workspaceState.update(LAST_INPUT_KEY, { ...remembered, [xsltPath]: chosen });
    await remember(context, LAST_STYLESHEET_KEY, chosen, xsltPath);
    return chosen;
}

async function remember(context: vscode.ExtensionContext, key: string, from: string, to: string): Promise<void> {
    const map = context.workspaceState.get<Record<string, string>>(key, {});
    await context.workspaceState.update(key, { ...map, [from]: to });
}

/** Asks for the stylesheet to apply to `inputPath`, offering the last-used and open ones first. */
async function pickStylesheet(context: vscode.ExtensionContext, inputPath: string): Promise<string | undefined> {
    const last = context.workspaceState.get<Record<string, string>>(LAST_STYLESHEET_KEY, {})[inputPath];

    type Item = vscode.QuickPickItem & { filePath?: string };
    const items: Item[] = [];
    if (last && fs.existsSync(last)) {
        items.push({ label: `$(history) ${path.basename(last)}`, description: 'last used', detail: vscode.workspace.asRelativePath(last), filePath: last });
    }
    for (const doc of vscode.workspace.textDocuments) {
        if (isXsltDocument(doc) && doc.uri.fsPath !== last) {
            items.push({ label: `$(file-code) ${path.basename(doc.uri.fsPath)}`, description: 'open', detail: vscode.workspace.asRelativePath(doc.uri), filePath: doc.uri.fsPath });
        }
    }

    let chosen: string | undefined;
    if (items.length > 0) {
        items.push({ label: '$(folder-opened) Browse...' });
        const pick = await vscode.window.showQuickPick(items, { placeHolder: `Stylesheet to apply to ${path.basename(inputPath)}` });
        if (!pick) {
            return undefined;
        }
        chosen = pick.filePath;
    }
    if (!chosen) {
        const files = await vscode.window.showOpenDialog({
            canSelectMany: false,
            openLabel: 'Select XSL/XSLT Stylesheet',
            filters: { 'XSL Files': ['xsl', 'xslt'], 'All Files': ['*'] },
        });
        if (!files || files.length === 0) {
            return undefined;
        }
        chosen = files[0].fsPath;
    }

    await remember(context, LAST_STYLESHEET_KEY, inputPath, chosen);
    return chosen;
}
