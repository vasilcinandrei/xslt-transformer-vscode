import * as path from 'path';
import { spawn, ChildProcess } from 'child_process';
import { execAsync } from './execAsync';

export const SAXON_JAR = 'Saxon-HE-12.10.jar';
export const XMLRESOLVER_JAR = 'xmlresolver-5.3.3.jar';
export const MIN_JAVA_VERSION = 11;

export interface JavaStatus {
    available: boolean;
    /** Major version, e.g. 17. 0 when unknown. */
    version: number;
    raw?: string;
}

const javaStatusCache = new Map<string, JavaStatus>();

/** Parses the major version out of `java -version` output ("1.8.0_352" → 8, "17.0.2" → 17). */
export function parseJavaMajorVersion(output: string): number {
    const m = output.match(/version\s+"(\d+)(?:\.(\d+))?/);
    if (!m) {
        return 0;
    }
    const first = parseInt(m[1], 10);
    return first === 1 && m[2] ? parseInt(m[2], 10) : first;
}

export async function checkJava(javaPath: string): Promise<JavaStatus> {
    const cached = javaStatusCache.get(javaPath);
    if (cached) {
        return cached;
    }
    let status: JavaStatus;
    try {
        const { stdout, stderr } = await execAsync(javaPath, ['-version']);
        const raw = (stderr || stdout).trim();
        status = { available: true, version: parseJavaMajorVersion(raw), raw };
    } catch {
        status = { available: false, version: 0 };
    }
    // Only a working Java is remembered, so installing one takes effect without a restart
    if (status.available && (status.version === 0 || status.version >= MIN_JAVA_VERSION)) {
        javaStatusCache.set(javaPath, status);
    }
    return status;
}

/**
 * The Java to use: the configured path, else "java" from PATH, else
 * $JAVA_HOME/bin/java (VS Code started from the Dock or Start menu often
 * doesn't see the PATH set up in shell profiles).
 */
export async function resolveJavaPath(configured: string): Promise<string> {
    if (configured) {
        return configured;
    }
    if ((await checkJava('java')).available) {
        return 'java';
    }
    const home = process.env.JAVA_HOME;
    if (home) {
        const candidate = path.join(home, 'bin', process.platform === 'win32' ? 'java.exe' : 'java');
        if ((await checkJava(candidate)).available) {
            return candidate;
        }
    }
    return 'java';
}

export function clearJavaStatusCache(): void {
    javaStatusCache.clear();
}

export function javaRequirementError(javaPath: string, status: JavaStatus): string | undefined {
    if (!status.available) {
        return `Java was not found ("${javaPath}"). Install Java ${MIN_JAVA_VERSION} or newer, ` +
            'or point the "ublValidator.javaPath" setting at a Java executable.';
    }
    if (status.version > 0 && status.version < MIN_JAVA_VERSION) {
        return `Java ${status.version} found, but Java ${MIN_JAVA_VERSION} or newer is required. ` +
            'Install a newer Java or set "ublValidator.javaPath".';
    }
    return undefined;
}

export class JavaToolError extends Error {
    constructor(readonly summary: string, readonly details: string) {
        super(details ? `${summary}\n${details}` : summary);
    }
}

export interface HelperResult {
    output: string;
    messages: string;
    /** file: URIs of documents written with xsl:result-document */
    written: string[];
}

interface Pending {
    id: number;
    /** The request line, kept so it can be re-sent after a restart */
    line: string;
    timeoutMs: number;
    timer?: NodeJS.Timeout;
    resolve: (r: HelperResult) => void;
    reject: (e: Error) => void;
}

/** Options for a user transform (see UblHelper.java). */
export interface TransformOptions {
    /** Stylesheet parameters by name; Clark notation {uri}local for namespaced names */
    parameters?: Record<string, string>;
    /** Template to call instead of applying templates ("xsl:initial-template" for the standard one) */
    initialTemplate?: string;
    initialMode?: string;
    /** Base URI for relative xsl:result-document hrefs (default: next to the source) */
    baseOutputUri?: string;
    /** Read a DTD and external entities from the local disk (user input, not validation) */
    localDtd?: boolean;
    /** Write xsl:result-document output to disk (otherwise it is discarded) */
    writeSecondary?: boolean;
}

export function encodeTransformOptions(o: TransformOptions | undefined): string {
    if (!o) {
        return '';
    }
    const lines: string[] = [];
    const add = (key: string, value: string | undefined) => {
        if (value !== undefined && value !== '') {
            lines.push(`${key}\t${value.replace(/[\t\r\n]+/g, ' ')}`);
        }
    };
    for (const [name, value] of Object.entries(o.parameters ?? {})) {
        add(`param:${name}`, String(value));
    }
    add('initialTemplate', o.initialTemplate);
    add('initialMode', o.initialMode);
    add('baseOutputUri', o.baseOutputUri);
    add('localDtd', o.localDtd ? '1' : undefined);
    add('writeSecondary', o.writeSecondary ? '1' : undefined);
    return lines.length ? Buffer.from(lines.join('\n'), 'utf8').toString('base64') : '';
}

export interface RequestOptions {
    /** Restart the helper if the request runs longer (0 = no limit) */
    timeoutMs?: number;
    /** Abort the request */
    signal?: AbortSignal;
    /**
     * Run the stylesheet sandboxed: it may only read files below these folders
     * and may not write files. Used for downloaded rule sets.
     */
    sandboxRoots?: string[];
}

/**
 * Client for the long-lived Java helper (java/UblHelper.java). One JVM serves
 * all transforms and validations, so start-up and Schematron compilation costs
 * are paid once per session instead of on every run.
 */
export class JavaHelper {
    private proc: ChildProcess | undefined;
    private starting: Promise<ChildProcess> | undefined;
    /** Unterminated response data: chunks received since the last newline */
    private partial: string[] = [];
    private nextId = 1;
    /**
     * Requests in the order they were sent. The helper answers them one at a
     * time in that order, so the first entry is the one it is working on.
     */
    private queue: Pending[] = [];
    private stderrTail = '';

    constructor(
        private readonly extensionPath: string,
        private readonly getJavaPath: () => string | Promise<string>
    ) {}

    private classpath(): string {
        const lib = path.join(this.extensionPath, 'lib');
        return [
            path.join(lib, 'classes'),
            path.join(lib, SAXON_JAR),
            path.join(lib, XMLRESOLVER_JAR),
        ].join(path.delimiter);
    }

    private ensureStarted(): Promise<ChildProcess> {
        if (this.proc && this.proc.exitCode === null && !this.proc.killed) {
            return Promise.resolve(this.proc);
        }
        // Concurrent callers share one start-up so only one JVM is ever spawned
        if (!this.starting) {
            this.starting = this.start().finally(() => {
                this.starting = undefined;
            });
        }
        return this.starting;
    }

    private async start(): Promise<ChildProcess> {
        const javaPath = await this.getJavaPath();
        const err = javaRequirementError(javaPath, await checkJava(javaPath));
        if (err) {
            throw new JavaToolError(err, '');
        }

        const proc = spawn(javaPath, ['-Xss8m', '-cp', this.classpath(), 'UblHelper', 'serve'], {
            stdio: ['pipe', 'pipe', 'pipe'],
        });
        this.proc = proc;
        this.partial = [];
        this.stderrTail = '';

        proc.stdout!.setEncoding('utf8');
        proc.stdout!.on('data', (chunk: string) => {
            if (this.proc === proc) {
                this.onData(chunk);
            }
        });
        proc.stderr!.setEncoding('utf8');
        proc.stderr!.on('data', (chunk: string) => {
            this.stderrTail = (this.stderrTail + chunk).slice(-4000);
        });
        // Writing to a JVM that already exited raises EPIPE; 'exit' handles the cleanup
        proc.stdin!.on('error', () => undefined);
        const onGone = (reason: string) => {
            if (this.proc === proc) {
                // The request being worked on is what killed it; the others get a fresh JVM
                this.restart(new JavaToolError(`Java helper stopped (${reason})`, this.stderrTail.trim()));
            }
        };
        proc.on('exit', code => onGone(`exit code ${code}`));
        proc.on('error', e => onGone(e.message));
        return proc;
    }

    private kill(): void {
        const proc = this.proc;
        this.proc = undefined;
        this.partial = [];
        if (proc) {
            proc.stdin?.end();
            proc.kill();
        }
    }

    /** Kills the helper and rejects every request with `error`. */
    private stopAll(error: Error): void {
        this.kill();
        const queue = this.queue;
        this.queue = [];
        for (const p of queue) {
            this.settle(p);
            p.reject(error);
        }
    }

    /**
     * Kills the helper, rejects the request it was working on with `error`
     * and re-sends the requests waiting behind it to a new helper.
     */
    private restart(error: Error): void {
        this.kill();
        const [current, ...waiting] = this.queue;
        this.queue = [];
        if (current) {
            this.settle(current);
            current.reject(error);
        }
        if (waiting.length === 0) {
            return;
        }
        for (const p of waiting) {
            this.settle(p);
        }
        this.ensureStarted().then(proc => {
            this.queue.push(...waiting);
            for (const p of waiting) {
                proc.stdin!.write(p.line);
            }
            this.startTimer();
        }, e => {
            for (const p of waiting) {
                p.reject(e);
            }
        });
    }

    private settle(p: Pending): void {
        if (p.timer) {
            clearTimeout(p.timer);
            p.timer = undefined;
        }
    }

    /** Starts the time limit of the request the helper is now working on. */
    private startTimer(): void {
        const current = this.queue[0];
        if (!current || current.timer || !current.timeoutMs) {
            return;
        }
        current.timer = setTimeout(() => {
            if (this.queue[0] === current) {
                // The helper is single-threaded: a runaway stylesheet would block every later request
                this.restart(new JavaToolError(
                    `Timed out after ${Math.round(current.timeoutMs / 1000)}s (setting: ublValidator.transformTimeoutSeconds)`, ''
                ));
            }
        }, current.timeoutMs);
    }

    private onData(chunk: string): void {
        // Responses can be tens of megabytes; only the new chunk is searched for line ends
        let from = 0;
        let nl: number;
        while ((nl = chunk.indexOf('\n', from)) >= 0) {
            this.partial.push(chunk.slice(from, nl));
            const line = this.partial.join('');
            this.partial = [];
            from = nl + 1;
            this.onResponse(line);
        }
        if (from < chunk.length) {
            this.partial.push(chunk.slice(from));
        }
    }

    private onResponse(line: string): void {
        const [idStr, status, out = '', msgs = '', sec = ''] = line.split('\t');
        const id = parseInt(idStr, 10);
        const index = this.queue.findIndex(p => p.id === id);
        if (index < 0) {
            return;
        }
        // Responses come in order, so nothing before this one can still be answered
        const done = this.queue.splice(0, index + 1);
        const p = done.pop()!;
        for (const lost of done) {
            this.settle(lost);
            lost.reject(new JavaToolError('No response from the Java helper', ''));
        }
        this.settle(p);
        this.startTimer();
        const output = Buffer.from(out, 'base64').toString('utf8');
        const messages = Buffer.from(msgs, 'base64').toString('utf8');
        if (status === 'ok') {
            const written = Buffer.from(sec, 'base64').toString('utf8').split('\n').filter(Boolean);
            p.resolve({ output, messages, written });
        } else {
            const [first, ...rest] = messages.split('\n');
            p.reject(new JavaToolError(first, rest.join('\n').trim()));
        }
    }

    private async request(args: string[], options: RequestOptions = {}): Promise<HelperResult> {
        for (const a of args) {
            if (/[\t\r\n]/.test(a)) {
                throw new Error(`Unsupported character in path: ${a}`);
            }
        }
        if (options.signal?.aborted) {
            throw new JavaToolError('Cancelled', '');
        }
        let proc = await this.ensureStarted();
        // A restart may have replaced the helper while this request waited for it
        while (proc !== this.proc) {
            proc = await this.ensureStarted();
        }
        if (options.signal?.aborted) {
            throw new JavaToolError('Cancelled', '');
        }
        const id = this.nextId++;
        const line = [String(id), ...args].join('\t') + '\n';
        return new Promise<HelperResult>((resolve, reject) => {
            const onAbort = () => {
                if (this.queue[0] === entry) {
                    // Only a restart stops a running transform; the rest are re-sent
                    this.restart(new JavaToolError('Cancelled', ''));
                } else {
                    // Not started yet: the helper's answer will simply be ignored
                    const i = this.queue.indexOf(entry);
                    if (i >= 0) {
                        this.queue.splice(i, 1);
                        entry.reject(new JavaToolError('Cancelled', ''));
                    }
                }
            };
            const entry: Pending = {
                id,
                line,
                // Sandboxed (downloaded) rules always get a ceiling
                timeoutMs: options.timeoutMs || (options.sandboxRoots ? 600_000 : 0),
                resolve: r => { options.signal?.removeEventListener('abort', onAbort); resolve(r); },
                reject: e => { options.signal?.removeEventListener('abort', onAbort); reject(e); },
            };
            this.queue.push(entry);
            options.signal?.addEventListener('abort', onAbort, { once: true });
            proc.stdin!.write(line);
            this.startTimer();
        });
    }

    /**
     * Runs an XSLT transform with Saxon-HE. Set `cache` for stylesheets that do
     * not change between runs (the bundled Schematron rules).
     */
    transform(
        xslPath: string,
        sourcePath: string,
        cache = false,
        options?: RequestOptions,
        transformOptions?: TransformOptions
    ): Promise<HelperResult> {
        const roots = options?.sandboxRoots?.join(path.delimiter) ?? '';
        return this.request(
            ['transform', xslPath, sourcePath, cache ? '1' : '0', roots, encodeTransformOptions(transformOptions)],
            options
        );
    }

    /** Validates a document against an XSD. Issues come back as tab-separated lines in `messages`. */
    validateXsd(schemaPath: string, documentPath: string, options?: RequestOptions): Promise<HelperResult> {
        return this.request(['xsd', schemaPath, documentPath], options);
    }

    /** Extracts a zip archive into `destDir`, refusing entries that escape it. */
    unzip(zipPath: string, destDir: string): Promise<HelperResult> {
        return this.request(['unzip', zipPath, destDir], { timeoutMs: 120000 });
    }

    /** Checks the enveloped XML signature of a document; see UblHelper.verifySignature. */
    verifySignature(documentPath: string, options?: RequestOptions): Promise<HelperResult> {
        return this.request(['verifysig', documentPath], { timeoutMs: 30000, ...options });
    }

    /** Returns "java=..." and "saxon=..." lines from the running helper. */
    ping(): Promise<HelperResult> {
        return this.request(['ping'], { timeoutMs: 30000 });
    }

    dispose(): void {
        this.stopAll(new JavaToolError('Java helper restarted', ''));
    }
}
