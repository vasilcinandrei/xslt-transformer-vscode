import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';

export interface ProjectProfile {
    name: string;
    sourceXml: string;
    xsltStylesheet: string;
    validationScope?: 'full' | 'xsd-only' | 'business-rules-only';
    enabled?: boolean;
    /** Stylesheet parameters by name ({uri}local for namespaced names) */
    parameters?: Record<string, string | number | boolean>;
    /** Template to call instead of applying templates to the input */
    initialTemplate?: string;
    initialMode?: string;
    /** Folder for files written with xsl:result-document (default: next to the input) */
    outputDir?: string;
}

export interface ProjectConfig {
    version: number;
    defaultProfile?: string;
    profiles: ProjectProfile[];
}

export const CONFIG_FILENAME = '.ublproject.json';

/**
 * The project config that applies to `forFile`: the one in its workspace
 * folder, else (with no file) the first workspace folder that has one.
 */
export function findConfigFile(forFile?: vscode.Uri): string | null {
    const folder = forFile && vscode.workspace.getWorkspaceFolder(forFile);
    const folders = folder ? [folder] : vscode.workspace.workspaceFolders ?? [];
    for (const f of folders) {
        const configPath = path.join(f.uri.fsPath, CONFIG_FILENAME);
        if (fs.existsSync(configPath)) {
            return configPath;
        }
    }
    return null;
}

export function loadConfig(configPath: string): ProjectConfig {
    const raw = fs.readFileSync(configPath, 'utf8');
    const parsed = JSON.parse(raw);
    validateConfig(parsed);
    return parsed as ProjectConfig;
}

function validateConfig(obj: any): void {
    if (!obj || typeof obj !== 'object') {
        throw new Error('Config must be a JSON object');
    }
    if (obj.version !== 1) {
        throw new Error(`Unsupported config version: ${obj.version}. Expected 1.`);
    }
    if (!Array.isArray(obj.profiles) || obj.profiles.length === 0) {
        throw new Error('Config must have at least one profile');
    }
    for (const p of obj.profiles) {
        if (!p.name || typeof p.name !== 'string') {
            throw new Error('Each profile must have a "name" string');
        }
        if (!p.sourceXml || typeof p.sourceXml !== 'string') {
            throw new Error(`Profile "${p.name}": missing "sourceXml"`);
        }
        if (!p.xsltStylesheet || typeof p.xsltStylesheet !== 'string') {
            throw new Error(`Profile "${p.name}": missing "xsltStylesheet"`);
        }
        if (p.parameters !== undefined && (typeof p.parameters !== 'object' || Array.isArray(p.parameters))) {
            throw new Error(`Profile "${p.name}": "parameters" must be an object of name/value pairs`);
        }
    }
}

export interface ResolvedProfile {
    name: string;
    sourceXml: string;
    xsltStylesheet: string;
    validationScope: 'full' | 'xsd-only' | 'business-rules-only';
    parameters: Record<string, string>;
    initialTemplate?: string;
    initialMode?: string;
    outputDir?: string;
}

export function resolveProfile(profile: ProjectProfile, configDir: string): ResolvedProfile {
    const parameters: Record<string, string> = {};
    for (const [k, v] of Object.entries(profile.parameters ?? {})) {
        parameters[k] = String(v);
    }
    return {
        name: profile.name,
        sourceXml: path.resolve(configDir, profile.sourceXml),
        xsltStylesheet: path.resolve(configDir, profile.xsltStylesheet),
        validationScope: profile.validationScope || 'full',
        parameters,
        initialTemplate: profile.initialTemplate || undefined,
        initialMode: profile.initialMode || undefined,
        outputDir: profile.outputDir ? path.resolve(configDir, profile.outputDir) : undefined,
    };
}

/** Enabled profiles of the config, resolved; with `file`, only those using it as stylesheet or input. */
export function profilesFor(configPath: string, file?: string): ResolvedProfile[] {
    const config = loadConfig(configPath);
    const dir = path.dirname(configPath);
    const resolved = config.profiles.filter(p => p.enabled !== false).map(p => resolveProfile(p, dir));
    const same = (a: string, b: string) => process.platform === 'win32' || process.platform === 'darwin'
        ? a.toLowerCase() === b.toLowerCase() : a === b;
    const matching = file ? resolved.filter(p => same(p.xsltStylesheet, file) || same(p.sourceXml, file)) : resolved;
    // Default profile first
    return matching.sort((a, b) => Number(b.name === config.defaultProfile) - Number(a.name === config.defaultProfile));
}

export async function pickProfile(profiles: ResolvedProfile[], defaultName?: string): Promise<ResolvedProfile | undefined> {
    if (profiles.length <= 1) {
        return profiles[0];
    }
    const picked = await vscode.window.showQuickPick(
        profiles.map(p => ({
            label: p.name,
            description: p.name === defaultName ? '(default)' : undefined,
            detail: `${vscode.workspace.asRelativePath(p.sourceXml)} → ${vscode.workspace.asRelativePath(p.xsltStylesheet)}`,
            profile: p,
        })),
        { placeHolder: 'Select a profile from .ublproject.json' }
    );
    return picked?.profile;
}
