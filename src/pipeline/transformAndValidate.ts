import { fileURLToPath } from 'url';
import { detectUblDocumentFromContent } from '../validation/documentDetector';
import { validateContent, ValidationContext } from '../validation/validator';
import { UblDocumentInfo, ValidationResult, ValidationScope } from '../validation/types';
import {
    runInstrumentedTransform, transferTraces, collectStylesheetModules, createMessageMapper,
    TraceEntry, OutputElement,
} from '../tracing/xsltTracer';
import { mapIssuesToXsltSource, TracedIssue } from '../tracing/errorTraceMapper';
import { JavaToolError, TransformOptions } from '../utils/javaRunner';

export interface TransformResult {
    output: string;
    isUbl: boolean;
    documentInfo: UblDocumentInfo | null;
    validationResult: ValidationResult | null;
    tracedIssues?: TracedIssue[];
    traceEntries?: TraceEntry[];
    outputElements?: OutputElement[];
    /** Why there are no traces although tracing was requested */
    traceNote?: string;
    /** xsl:message output and warnings from the transform */
    messages: string;
    /** Main stylesheet plus local includes/imports */
    stylesheetFiles: string[];
    /** Files written with xsl:result-document (native paths) */
    writtenFiles: string[];
}

export interface PipelineOptions extends TransformOptions {
    sourceXml: string;
    xsltStylesheet: string;
    validationScope?: ValidationScope;
    /** Trace output elements back to the stylesheet (only done when the output is UBL, unless traceAlways) */
    enableTracing?: boolean;
    /** Trace even when the output isn't UBL (the mapping view) */
    traceAlways?: boolean;
    onProgress?: (message: string) => void;
    signal?: AbortSignal;
}

/**
 * Transforms the source with Saxon-HE (XSLT 1.0–3.0) and, when the output is a
 * UBL document, validates it. Transform errors are thrown; partial output from
 * a failed transform is never treated as a result.
 *
 * The output is always that of the stylesheet as written. Tracing runs an
 * instrumented copy separately and only borrows its element-to-line map, so
 * instrumentation can never change what the user sees or what gets validated.
 */
export async function transformAndValidate(
    options: PipelineOptions,
    ctx: ValidationContext
): Promise<TransformResult> {
    const { sourceXml, xsltStylesheet, validationScope = 'full', enableTracing = false, onProgress, signal } = options;
    const requestOptions = { timeoutMs: ctx.timeoutMs, signal };
    const transformOptions: TransformOptions = {
        parameters: options.parameters,
        initialTemplate: options.initialTemplate,
        initialMode: options.initialMode,
        baseOutputUri: options.baseOutputUri,
        localDtd: true,
    };
    const stylesheetFiles = collectStylesheetModules(xsltStylesheet);
    const mapMessage = createMessageMapper(new Map(), stylesheetFiles);

    onProgress?.('Running XSLT transformation...');
    let output: string;
    let messages: string;
    let written: string[];
    try {
        ({ output, messages, written } = await ctx.helper.transform(
            xsltStylesheet, sourceXml, false, requestOptions, { ...transformOptions, writeSecondary: true }
        ));
    } catch (e) {
        if (e instanceof JavaToolError) {
            throw new JavaToolError(mapMessage(e.summary), mapMessage(e.details));
        }
        throw e;
    }
    messages = mapMessage(messages);
    const writtenFiles = written.map(uri => fileURLToPath(uri));

    onProgress?.('Detecting document type...');
    const docInfo = detectUblDocumentFromContent(output);

    let traceEntries: TraceEntry[] | undefined;
    let outputElements: OutputElement[] | undefined;
    let traceNote: string | undefined;
    if (enableTracing && (docInfo || options.traceAlways)) {
        onProgress?.('Tracing output to the stylesheet...');
        try {
            const traced = await runInstrumentedTransform(ctx.helper, sourceXml, xsltStylesheet, requestOptions, transformOptions);
            const moved = transferTraces(traced, output);
            if (moved) {
                traceEntries = moved.traceEntries;
                outputElements = moved.elements;
            } else {
                traceNote = 'Tracing was skipped: this stylesheet produces different output when instrumented ' +
                    '(it inspects the attributes of elements it creates). Problems are shown without XSLT links.';
            }
        } catch (e: any) {
            if (signal?.aborted) {
                throw e;
            }
            traceNote = `Tracing failed, so problems are shown without XSLT links: ${e instanceof JavaToolError ? e.summary : e?.message}`;
        }
    }

    if (!docInfo) {
        return {
            output, isUbl: false, documentInfo: null, validationResult: null, messages,
            stylesheetFiles, writtenFiles, traceEntries, outputElements, traceNote,
        };
    }

    const validationResult = await validateContent(output, docInfo, validationScope, ctx, onProgress, signal);

    return {
        output,
        isUbl: true,
        documentInfo: docInfo,
        validationResult,
        tracedIssues: outputElements
            ? mapIssuesToXsltSource(validationResult.issues, traceEntries!, outputElements)
            : undefined,
        traceEntries,
        outputElements,
        traceNote,
        messages,
        stylesheetFiles,
        writtenFiles,
    };
}
