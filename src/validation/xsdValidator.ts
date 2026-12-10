import * as vscode from 'vscode';
import { ValidationIssue } from './types';
import { ElementIndex } from './svrlParser';

/**
 * Parses the issue lines produced by the Java helper's "xsd" command:
 * "line \t column \t severity \t message". Severity "fatal" means the
 * document is not well-formed XML.
 *
 * Xerces reports the position just past the start tag of the element in
 * error; with `index` the issue is moved to the start of that element.
 */
export function parseXsdIssues(messages: string, index?: ElementIndex): ValidationIssue[] {
    const byEnd = new Map<string, number>();
    index?.elements.forEach((e, i) => byEnd.set(`${e.endLine}:${e.endColumn}`, i));
    const issues: ValidationIssue[] = [];
    const seen = new Set<string>();
    for (const raw of messages.split(/\r?\n/)) {
        const parts = raw.split('\t');
        if (parts.length < 4) {
            continue;
        }
        const [lineStr, colStr, severity, ...rest] = parts;
        const line = Math.max(1, parseInt(lineStr, 10) || 1);
        const element = byEnd.get(`${line}:${parseInt(colStr, 10)}`);
        const message = simplifyXsdMessage(rest.join(' '));
        // An invalid value is reported twice: by the datatype and by the element
        // ("cvc-datatype-valid..." then "cvc-type.3.1.3: The value ... of element ... is not valid")
        const key = `${line}:${colStr}`;
        if (/^cvc-(type|complex-type)\.3\.1\.3|^cvc-complex-type\.2\.2/.test(message) && seen.has(key)) {
            continue;
        }
        if (/^cvc-datatype-valid/.test(message)) {
            seen.add(key);
        }
        const e = element !== undefined ? index!.elements[element] : undefined;
        // "cvc-complex-type.2.4.a: ..." → code in the Problems code column, plain message
        const coded = message.match(/^(cvc-[\w.-]+):\s*(.*)$/s);
        issues.push({
            line: e ? e.startLine : line,
            column: e ? e.startColumn - 1 : 0,
            message: coded ? explainXsdMessage(coded[2]) : severity === 'fatal' ? `Not well-formed XML: ${message}` : message,
            severity: severity === 'warning' ? vscode.DiagnosticSeverity.Warning : vscode.DiagnosticSeverity.Error,
            source: 'xsd',
            ruleId: severity === 'fatal' ? 'not-well-formed' : coded?.[1],
            element,
        });
    }
    return issues;
}

const UBL_NS_PREFIXES: Record<string, string> = {
    'urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2': 'cbc',
    'urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2': 'cac',
    'urn:oasis:names:specification:ubl:schema:xsd:CommonExtensionComponents-2': 'ext',
};

/**
 * Xerces lists expected elements as {"urn:...CommonBasicComponents-2":IssueDate};
 * shorten those to the familiar cbc:IssueDate form.
 */
export function simplifyXsdMessage(message: string): string {
    return message.replace(/"([^"]+)":([A-Za-z][\w.-]*)/g, (whole, ns: string, name: string) => {
        const prefix = UBL_NS_PREFIXES[ns];
        return prefix ? `${prefix}:${name}` : whole;
    });
}

/** Element names in Xerces messages, with or without braces: '{cbc:IssueDate}' or 'cbc:IssueDate'. */
const unbrace = (names: string) => names.replace(/^\{|\}$/g, '').split(/,\s*/).join(', ');

/**
 * Rewords the most common schema messages, which say what is wrong in
 * parser terms, into what to look for in the document.
 */
export function explainXsdMessage(message: string): string {
    let m = message.match(/^Invalid content was found starting with element '([^']+)'\. One of '([^']+)' is expected\.$/s);
    if (m) {
        return `Unexpected element ${unbrace(m[1])}. Expected here: ${unbrace(m[2])} (a required element is missing, or elements are in the wrong order).`;
    }
    m = message.match(/^Invalid content was found starting with element '([^']+)'\. No child element is expected at this point\.$/s);
    if (m) {
        return `Unexpected element ${unbrace(m[1])}: nothing more is allowed here (it may be misplaced or misspelled).`;
    }
    m = message.match(/^The content of element '([^']+)' is not complete\. One of '([^']+)' is expected\.$/s);
    if (m) {
        return `${unbrace(m[1])} is incomplete. Missing one of: ${unbrace(m[2])}.`;
    }
    return message;
}
