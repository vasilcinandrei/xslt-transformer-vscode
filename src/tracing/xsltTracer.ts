import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL, fileURLToPath } from 'url';
import { scanStartTags, getAttribute, escapeAttribute, XmlStartTag } from './xmlTokenizer';
import { JavaHelper, JavaToolError, RequestOptions, TransformOptions } from '../utils/javaRunner';
import { declareUtf8, readXmlFile } from '../utils/xmlText';
import { scanXml, escapeRegex, XmlElement } from '../utils/xmlScan';

export interface TraceEntry {
    /** Line of the element's '<' in the output */
    outputLine: number;
    /** Line of the '>' that ends its start tag (validators report this one) */
    endLine: number;
    sourceFile: string;
    sourceLine: number;
    /** The element name for context */
    elementName: string;
}

/** An element in the transform output, in document order. */
export interface OutputElement extends XmlElement {
    /** Index into the trace entries, when a literal result element in the stylesheet made it */
    trace?: number;
}

/** Trace data for one transform output. */
export interface OutputTrace {
    traceEntries: TraceEntry[];
    elements: OutputElement[];
}

export const XSLT_NS = 'http://www.w3.org/1999/XSL/Transform';
export const TRACE_NS = 'urn:x-ubl-validator:trace';
const TRACE_PREFIX = 'ublvtrace';

/**
 * Adds a trace attribute (ublvtrace:t="fileIndex:line") to every literal
 * result element inside templates, functions and other instructions.
 *
 * An attribute is used rather than an injected comment node so that element
 * sequences keep their type (e.g. as="element()*" variables and template
 * results), string values are unchanged, and no lines are added — Saxon error
 * line numbers keep matching the user's file.
 *
 * `xml:base` on the root keeps relative URIs (xsl:include, document(),
 * unparsed-text()) resolving against the original location even though the
 * instrumented copy lives in a temp folder. `rewriteHref` lets the caller
 * point xsl:include/xsl:import at instrumented copies of included modules.
 */
export function instrumentStylesheetText(
    content: string,
    fileIndex: number,
    originalPath: string,
    rewriteHref?: (href: string) => string | undefined
): string {
    const tags = scanStartTags(content);
    const root = tags.find(t => t.ancestors.length === 0);
    if (!root || root.namespace !== XSLT_NS || (root.localName !== 'stylesheet' && root.localName !== 'transform')) {
        // Simplified stylesheet (literal result element as root) — run uninstrumented
        return addRootBase(content, root, originalPath, false);
    }

    const edits: { offset: number; end: number; text: string }[] = [];

    for (const tag of tags) {
        if (tag === root) {
            continue;
        }
        if (tag.namespace === XSLT_NS) {
            if ((tag.localName === 'include' || tag.localName === 'import') && rewriteHref) {
                const href = getAttribute(tag, 'href');
                const replacement = href ? rewriteHref(href.value) : undefined;
                if (href && replacement) {
                    edits.push({ offset: href.valueStart, end: href.valueEnd, text: escapeAttribute(replacement) });
                }
            }
            continue;
        }
        if (isInsideInstructions(tag)) {
            edits.push({
                offset: tag.closeOffset,
                end: tag.closeOffset,
                text: ` ${TRACE_PREFIX}:t="${fileIndex}:${tag.line}"`,
            });
        }
    }

    let result = content;
    for (const e of edits.sort((a, b) => b.offset - a.offset)) {
        result = result.slice(0, e.offset) + e.text + result.slice(e.end);
    }
    return addRootBase(result, scanStartTags(result).find(t => t.ancestors.length === 0), originalPath, true);
}

/** True when the literal element sits under an XSLT declaration (not top-level user data). */
function isInsideInstructions(tag: XmlStartTag): boolean {
    const topLevel = tag.ancestors[1];
    return topLevel !== undefined && topLevel.namespace === XSLT_NS;
}

function addRootBase(content: string, root: XmlStartTag | undefined, originalPath: string, addTraceNs: boolean): string {
    if (!root) {
        return content;
    }
    const originalUri = pathToFileURL(originalPath).toString();
    const attrs: string[] = [];
    const existingBase = getAttribute(root, 'xml:base');
    let result = content;
    if (existingBase) {
        const resolved = new URL(existingBase.value, originalUri).toString();
        result = result.slice(0, existingBase.valueStart) + escapeAttribute(resolved) + result.slice(existingBase.valueEnd);
    } else {
        attrs.push(`xml:base="${escapeAttribute(originalUri)}"`);
    }
    if (addTraceNs) {
        attrs.push(`xmlns:${TRACE_PREFIX}="${TRACE_NS}"`);
    }
    if (attrs.length === 0) {
        return result;
    }
    // Insert right after the root element name; offsets before it are unchanged
    const insertAt = root.start + 1 + root.name.length;
    return result.slice(0, insertAt) + ' ' + attrs.join(' ') + result.slice(insertAt);
}

export interface InstrumentedStylesheets {
    mainPath: string;
    /** Original file paths, indexed by the file index used in trace attributes */
    files: string[];
    tempDir: string;
    cleanup: () => void;
    /** Rewrites temp paths in tool messages back to the original paths */
    mapMessage: (message: string) => string;
}

/**
 * Instruments the main stylesheet and every locally resolvable
 * xsl:include/xsl:import into a temp folder.
 */
export function instrumentStylesheets(mainXsltPath: string): InstrumentedStylesheets {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ubl-trace-'));
    const cleanup = () => fs.rmSync(tempDir, { recursive: true, force: true });
    const files: string[] = [];
    const tempByOriginal = new Map<string, string>();

    const instrument = (originalPath: string): string => {
        const key = path.resolve(originalPath);
        const existing = tempByOriginal.get(key);
        if (existing) {
            return existing;
        }
        const index = files.length;
        files.push(key);
        const tempPath = path.join(tempDir, `${index}-${path.basename(key)}`);
        tempByOriginal.set(key, tempPath);

        // Read in the declared encoding; the copy is always written as UTF-8
        const content = declareUtf8(readXmlFile(key));
        const instrumented = instrumentStylesheetText(content, index, key, href => {
            const target = resolveLocalHref(href, key);
            return target ? pathToFileURL(instrument(target)).toString() : undefined;
        });
        fs.writeFileSync(tempPath, instrumented, 'utf8');
        return tempPath;
    };

    let mainPath: string;
    try {
        mainPath = instrument(mainXsltPath);
    } catch (e) {
        cleanup();
        throw e;
    }

    return { mainPath, files, tempDir, cleanup, mapMessage: createMessageMapper(tempByOriginal) };
}

/**
 * The main stylesheet and every local module it includes or imports,
 * recursively (unreadable modules are skipped).
 */
export function collectStylesheetModules(mainXsltPath: string): string[] {
    const files: string[] = [];
    const visit = (p: string) => {
        const key = path.resolve(p);
        if (files.includes(key)) {
            return;
        }
        files.push(key);
        let content: string;
        try {
            content = readXmlFile(key);
        } catch {
            return;
        }
        for (const tag of scanStartTags(content)) {
            if (tag.namespace === XSLT_NS && (tag.localName === 'include' || tag.localName === 'import')) {
                const href = getAttribute(tag, 'href');
                const target = href && resolveLocalHref(href.value, key);
                if (target) {
                    visit(target);
                }
            }
        }
    };
    visit(mainXsltPath);
    return files;
}

/**
 * Returns a function that rewrites file URIs (and temp copies, if any) in
 * Saxon messages to the native paths of the original files.
 */
export function createMessageMapper(tempByOriginal: Map<string, string>, originals: string[] = []): (message: string) => string {
    const replacements: [string | RegExp, string][] = [];
    const all = new Set([...tempByOriginal.keys(), ...originals]);
    for (const original of all) {
        const temp = tempByOriginal.get(original);
        if (temp) {
            for (const variant of pathVariants(temp)) {
                replacements.push([variant, original]);
            }
        }
        // Saxon cites the original as a file: URI; show the native path
        // (on Windows "file:/C:/x/a.xsl" would otherwise never match "C:\\x\\a.xsl")
        for (const uri of fileUriVariants(original)) {
            replacements.push([uri, original]);
        }
    }
    // Longest first so file: URIs are replaced before bare paths
    replacements.sort((a, b) => String(b[0]).length - String(a[0]).length);
    // Saxon sometimes names a module by its file name only ("at line 4 in 0-main.xsl")
    for (const [original, temp] of tempByOriginal) {
        replacements.push([new RegExp(`\\b${escapeRegex(path.basename(temp))}\\b`, 'g'), path.basename(original)]);
    }
    return (message: string) => {
        let out = message;
        for (const [from, to] of replacements) {
            out = typeof from === 'string' ? out.split(from).join(to) : out.replace(from, to);
        }
        return out;
    };
}

function fileUriVariants(p: string): string[] {
    const url = pathToFileURL(p);
    return [url.toString(), 'file:' + url.pathname, decodeURIComponent(url.toString()), 'file:' + decodeURIComponent(url.pathname)];
}

function pathVariants(p: string): string[] {
    const variants = new Set<string>();
    const add = (q: string) => {
        // file:///tmp/x and Java's file:/tmp/x, percent-encoded or not: Node encodes
        // characters Java leaves alone (e.g. "~" on Windows, non-ASCII letters)
        for (const v of fileUriVariants(q)) {
            variants.add(v);
        }
        variants.add(q);
    };
    add(p);
    try {
        add(fs.realpathSync(p));
    } catch {
        // ignore
    }
    return [...variants];
}

function resolveLocalHref(href: string, fromFile: string): string | undefined {
    try {
        const url = new URL(href, pathToFileURL(fromFile));
        if (url.protocol !== 'file:') {
            return undefined;
        }
        const p = fileURLToPath(url);
        return fs.existsSync(p) ? p : undefined;
    } catch {
        return undefined;
    }
}

/** Matches a trace attribute (capturing file index and line) or the trace namespace declaration. */
function traceAttributePattern(prefix: string): RegExp {
    const p = escapeRegex(prefix);
    return new RegExp(`\\s+${p}:t="(\\d+):(\\d+)"|\\s+xmlns:${p}="${escapeRegex(TRACE_NS)}"`, 'g');
}

/**
 * Extracts trace attributes from the output of an instrumented transform
 * and returns the output with every trace artefact removed.
 */
export function parseTracedOutput(raw: string, files: string[]): { cleanOutput: string } & OutputTrace {
    const nsMatch = raw.match(new RegExp(`xmlns:([\\w.-]+)="${escapeRegex(TRACE_NS)}"`));
    const { text, elements } = scanXml(raw, nsMatch ? traceAttributePattern(nsMatch[1]) : undefined);
    const traceEntries: TraceEntry[] = [];
    const plain: OutputElement[] = elements.map(({ captured, ...rest }) => {
        const e: OutputElement = rest;
        const traceAttr = captured && { file: parseInt(captured[0], 10), line: parseInt(captured[1], 10) };
        if (traceAttr) {
            e.trace = traceEntries.length;
            traceEntries.push({
                outputLine: e.startLine,
                endLine: e.endLine,
                sourceFile: files[traceAttr.file] ?? '',
                sourceLine: traceAttr.line,
                elementName: e.name,
            });
        }
        return e;
    });
    return { cleanOutput: text, traceEntries, elements: plain };
}

/**
 * Moves the traces of an instrumented run onto the real (uninstrumented)
 * output, element by element in document order. Returns undefined when the
 * two outputs don't have the same element structure — instrumentation then
 * changed what the stylesheet did, and no trace can be trusted.
 */
export function transferTraces(traced: OutputTrace, output: string): OutputTrace | undefined {
    const { elements } = scanXml(output);
    if (elements.length !== traced.elements.length) {
        return undefined;
    }
    const traceEntries: TraceEntry[] = [];
    const result: OutputElement[] = [];
    for (let k = 0; k < elements.length; k++) {
        const e: OutputElement = { ...elements[k] };
        const t = traced.elements[k];
        if (e.name !== t.name || e.parent !== t.parent) {
            return undefined;
        }
        if (t.trace !== undefined) {
            const entry = traced.traceEntries[t.trace];
            e.trace = traceEntries.length;
            traceEntries.push({ ...entry, outputLine: e.startLine, endLine: e.endLine });
        }
        result.push(e);
    }
    return { traceEntries, elements: result };
}

/**
 * Runs the transform with instrumented stylesheets and returns the clean
 * output plus trace data. Errors reference the original file paths.
 */
export async function runInstrumentedTransform(
    helper: JavaHelper,
    sourceXml: string,
    xsltPath: string,
    options?: RequestOptions,
    transformOptions?: TransformOptions
): Promise<{ cleanOutput: string; messages: string; stylesheetFiles: string[] } & OutputTrace> {
    const inst = instrumentStylesheets(xsltPath);
    try {
        const { output, messages } = await helper.transform(inst.mainPath, sourceXml, false, options, transformOptions);
        const parsed = parseTracedOutput(output, inst.files);
        return { ...parsed, messages: inst.mapMessage(messages), stylesheetFiles: inst.files };
    } catch (e: any) {
        if (e instanceof JavaToolError) {
            throw new JavaToolError(inst.mapMessage(e.summary), inst.mapMessage(e.details));
        }
        throw e;
    } finally {
        inst.cleanup();
    }
}
