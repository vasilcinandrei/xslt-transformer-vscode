import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { unwrapSbdh } from './documentDetector';
import { UblDocumentInfo, ValidationCheck, ValidationIssue, ValidationResult, ValidationScope } from './types';
import { RuleResolver } from '../rules/ruleStore';
import { parseXsdIssues } from './xsdValidator';
import { parseSvrlOutputFromContent, buildElementIndex } from './svrlParser';
import { writeTempFile } from '../utils/tempFile';
import { JavaHelper } from '../utils/javaRunner';
import { resolveArtifact } from '../config/settings';
import { declareUtf8 } from '../utils/xmlText';

export { declareUtf8 };

export interface ValidationContext {
    helper: JavaHelper;
    bundledArtifactsPath: string;
    /** Replacement artifacts folder for the XSD schemas ('' for none) */
    artifactsOverridePath: string;
    /** Chooses (and downloads) the business rules for each document */
    rules: RuleResolver;
    /** User-supplied compiled Schematron files, run on every UBL document */
    customSchematron: string[];
    /** Per-request limit for the Java helper (0 = none) */
    timeoutMs?: number;
}

/**
 * Runs XSD and Schematron validation on document content. Tool failures are
 * collected in `toolErrors` rather than thrown so one broken check doesn't
 * hide the results of the others.
 */
export async function validateContent(
    content: string,
    docInfo: UblDocumentInfo,
    scope: ValidationScope,
    ctx: ValidationContext,
    onProgress?: (message: string) => void,
    signal?: AbortSignal
): Promise<ValidationResult> {
    const requestOptions = { timeoutMs: ctx.timeoutMs, signal };
    if (docInfo.wrapped) {
        content = unwrapSbdh(content);
    }
    const issues: ValidationIssue[] = [];
    const checks: ValidationCheck[] = [];
    const toolErrors: string[] = [];
    const notes: string[] = [];
    // The text is written as UTF-8, so its declaration must say so (lines are unchanged)
    const tmp = writeTempFile(declareUtf8(content), '.xml');
    const index = buildElementIndex(content);
    let wellFormed = true;

    try {
        if (scope === 'full' || scope === 'xsd-only') {
            onProgress?.('Running XSD validation...');
            const xsdFile = resolveArtifact(
                ctx.bundledArtifactsPath, ctx.artifactsOverridePath,
                path.join('xsd', 'ubl-2.1', 'maindoc', `UBL-${docInfo.rootElement}-2.1.xsd`)
            );
            try {
                if (!fs.existsSync(xsdFile)) {
                    // UBL 2.2/2.3 document types have no UBL 2.1 schema
                    notes.push(`No UBL 2.1 schema exists for ${docInfo.rootElement} (a newer UBL document type), so the XSD check was skipped.`);
                } else {
                    const { messages } = await ctx.helper.validateXsd(xsdFile, tmp.filePath, requestOptions);
                    const xsdIssues = parseXsdIssues(messages, index);
                    issues.push(...xsdIssues);
                    wellFormed = !xsdIssues.some(i => i.ruleId === 'not-well-formed');
                    checks.push({ id: 'xsd', label: 'XSD', passed: !xsdIssues.some(isError) });
                }
            } catch (e: any) {
                toolErrors.push(`XSD validation failed: ${e.message}`);
                checks.push({ id: 'xsd', label: 'XSD', passed: null });
            }
        }

        if (!wellFormed) {
            notes.push('Business rules were not checked because the document is not well-formed XML.');
            if (scope === 'full' || scope === 'business-rules-only') {
                checks.push({ id: 'rules', label: 'Business rules', passed: null, reason: 'the XML is not well-formed; fix that first' });
            }
        } else if (scope === 'full' || scope === 'business-rules-only') {
            onProgress?.('Selecting business rules...');
            const plan = await ctx.rules.plan(content, docInfo, onProgress);
            notes.push(...plan.notes);
            for (const u of plan.unavailable) {
                toolErrors.push(`${u.label} rules could not be run: ${u.error}`);
                checks.push({ id: u.id, label: u.label, passed: null, reason: u.reason });
            }
            if (plan.noRules) {
                checks.push({ id: 'rules', label: 'Business rules', passed: null, reason: plan.noRules });
            }
            const custom: { id: string; label: string; version?: string; reason: string; xsltPaths: string[]; sandboxRoots: string[] }[] = [];
            for (const p of ctx.customSchematron) {
                const label = path.basename(p).replace(/\.(xslt?|sch|sef\.json)$/i, '');
                const reason = 'ublValidator.rules.customSchematron';
                let xslt = p;
                if (/\.sch$/i.test(p)) {
                    try {
                        if (!fs.existsSync(p)) {
                            throw new Error(`file not found: ${p}`);
                        }
                        if (!ctx.rules.compileCustomSchematron) {
                            throw new Error('Schematron compilation is not available');
                        }
                        onProgress?.(`Compiling ${label} rules...`);
                        xslt = await ctx.rules.compileCustomSchematron(p);
                    } catch (e: any) {
                        toolErrors.push(`${label} rules could not be compiled: ${e.summary ?? e.message}`);
                        checks.push({ id: 'custom', label, passed: null, reason });
                        continue;
                    }
                }
                // The compiled copy lives elsewhere; it may read files next to the original
                custom.push({ id: 'custom', label, reason, xsltPaths: [xslt], sandboxRoots: [...new Set([path.dirname(p), path.dirname(xslt)])] });
            }

            const runCheck = async (check: { id: string; xsltPaths: string[]; sandboxRoots: string[] }) => {
                const ruleIssues: ValidationIssue[] = [];
                for (const xslt of check.xsltPaths) {
                    if (!fs.existsSync(xslt)) {
                        throw new Error(`Rules file not found: ${xslt}`);
                    }
                    const { output } = await ctx.helper.transform(xslt, tmp.filePath, true, {
                        ...requestOptions,
                        // Rules never write files and only read their own folder
                        sandboxRoots: check.sandboxRoots,
                    });
                    ruleIssues.push(...parseSvrlOutputFromContent(output, index, check.id));
                }
                return ruleIssues;
            };

            for (const planned of [...plan.checks, ...custom]) {
                let check: typeof planned = planned;
                onProgress?.(`Checking ${check.label} rules...`);
                let label = ruleLabel(check);
                try {
                    let ruleIssues: ValidationIssue[];
                    try {
                        ruleIssues = await runCheck(check);
                    } catch (e: any) {
                        const fallback = 'fallback' in check ? check.fallback : undefined;
                        if (!fallback || notWellFormedIssue(e) || signal?.aborted) {
                            throw e;
                        }
                        // A damaged download: use the bundled rules now, download again next time
                        ctx.rules.markBroken?.(check.id);
                        notes.push(`${label}: the downloaded rules could not be used (${e.summary ?? e.message}); checked with the bundled version.`);
                        check = fallback;
                        label = ruleLabel(check);
                        ruleIssues = await runCheck(check);
                    }
                    issues.push(...ruleIssues);
                    checks.push({ id: check.id, label, passed: !ruleIssues.some(isError), reason: check.reason });
                } catch (e: any) {
                    const parse = notWellFormedIssue(e);
                    if (parse) {
                        // Only reached with scope business-rules-only (XSD would have caught it)
                        issues.push(parse);
                        notes.push('Business rules were not checked because the document is not well-formed XML.');
                        break;
                    }
                    toolErrors.push(`${label} validation failed: ${e.summary ?? e.message}`);
                    checks.push({ id: check.id, label, passed: null, reason: check.reason });
                }
            }
        }
    } finally {
        tmp.cleanup();
    }

    return { issues, documentInfo: docInfo, checks, toolErrors, notes };
}

/** "Peppol BIS Billing 3.0 (rules 3.1.0)" */
function ruleLabel(check: { label: string; version?: string }): string {
    return check.version ? `${check.label} (rules ${check.version})` : check.label;
}

/** Turns Saxon's report of a parse error in the document into an issue. */
function notWellFormedIssue(e: any): ValidationIssue | undefined {
    const text = `${e?.message ?? ''}`;
    if (!/SAXParseException/.test(text)) {
        return undefined;
    }
    const line = parseInt(text.match(/lineNumber:\s*(\d+)/)?.[1] ?? '1', 10);
    const message = text.split('\n')[0].replace(/^.*SAXParseException[^:]*:\s*(?:lineNumber:[^;]*;\s*columnNumber:[^;]*;\s*)?/, '');
    return {
        line, column: 0, message: `Not well-formed XML: ${message}`,
        severity: vscode.DiagnosticSeverity.Error, source: 'xsd', ruleId: 'not-well-formed',
    };
}

function isError(i: ValidationIssue): boolean {
    return i.severity === vscode.DiagnosticSeverity.Error;
}
