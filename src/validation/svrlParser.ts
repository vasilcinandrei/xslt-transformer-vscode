import * as vscode from 'vscode';
import { IssueSource, ValidationIssue } from './types';
import { scanXml, localName, escapeRegex, decodeXmlEntities, XmlElement } from '../utils/xmlScan';

interface SvrlAssertion {
    id: string;
    flag: string;
    location: string;
    text: string;
}

interface XPathSegment {
    elementName: string;
    index: number; // 1-based occurrence index
}

export function parseSvrlOutputFromContent(
    svrlXml: string,
    sourceContent: string | ElementIndex,
    source: IssueSource
): ValidationIssue[] {
    const index = typeof sourceContent === 'string' ? buildElementIndex(sourceContent) : sourceContent;
    const issues: ValidationIssue[] = [];
    // failed-assert: rule violations; successful-report: warnings/info from Schematron
    const pattern = /<svrl:(failed-assert|successful-report)\b[\s\S]*?<\/svrl:\1>/g;
    let match;
    while ((match = pattern.exec(svrlXml)) !== null) {
        const assertion = parseAssertionBlock(match[0]);
        if (assertion) {
            issues.push(assertionToIssue(assertion, index, source));
        }
    }
    return issues;
}

/** The elements of a document with their children, for resolving SVRL locations. */
export interface ElementIndex {
    elements: XmlElement[];
    children: Map<number, number[]>;
}

export function buildElementIndex(content: string): ElementIndex {
    const { elements } = scanXml(content);
    const children = new Map<number, number[]>();
    elements.forEach((e, i) => {
        const list = children.get(e.parent);
        if (list) {
            list.push(i);
        } else {
            children.set(e.parent, [i]);
        }
    });
    return { elements, children };
}

function parseAssertionBlock(block: string): SvrlAssertion | null {
    const idMatch = block.match(/\bid="([^"]*?)"/);
    const flagMatch = block.match(/\bflag="([^"]*?)"/);
    const locationMatch = block.match(/\blocation="([^"]*?)"/);
    const textMatch = block.match(/<svrl:text>([\s\S]*?)<\/svrl:text>/);

    if (!textMatch) {
        return null;
    }

    const id = idMatch ? decodeXmlEntities(idMatch[1]) : '';
    let text = decodeXmlEntities(textMatch[1].replace(/<[^>]+>/g, '').trim().replace(/\s+/g, ' '));
    // Many rule texts repeat their own id ("[NO-R-002]-For Norwegian ..."); it is shown separately
    if (id) {
        text = text.replace(new RegExp(`^\\[?${escapeRegex(id)}\\]?\\s*[-:]?\\s*`), '');
    }
    return {
        id,
        flag: flagMatch ? flagMatch[1] : 'error',
        location: locationMatch ? decodeXmlEntities(locationMatch[1]) : '',
        text,
    };
}

function assertionToIssue(
    assertion: SvrlAssertion,
    index: ElementIndex,
    source: IssueSource
): ValidationIssue {
    const element = resolveElementFromXPath(assertion.location, index);
    const e = element !== undefined ? index.elements[element] : undefined;
    return {
        line: e ? e.startLine : 1,
        column: e ? e.startColumn - 1 : 0,
        message: assertion.id ? `[${assertion.id}] ${assertion.text}` : assertion.text,
        severity: mapFlagToSeverity(assertion.flag),
        ruleId: assertion.id || undefined,
        source,
        element,
    };
}

function mapFlagToSeverity(flag: string): vscode.DiagnosticSeverity {
    switch (flag.toLowerCase()) {
        case 'fatal':
        case 'error':
            return vscode.DiagnosticSeverity.Error;
        case 'warning':
            return vscode.DiagnosticSeverity.Warning;
        case 'information':
        case 'info':
            return vscode.DiagnosticSeverity.Information;
        default:
            return vscode.DiagnosticSeverity.Error;
    }
}

/**
 * Parse an SVRL XPath location into structured segments. Handles the forms
 * produced by the common Schematron compilers:
 *   /*:Invoice[namespace-uri()='urn:...'][1]/*:InvoiceLine[namespace-uri()='urn:...'][2]  (ISO skeleton)
 *   /Q{urn:...}Invoice[1]/Q{urn:...}InvoiceLine[2]                                       (SchXslt)
 *   /Invoice/cac:AccountingSupplierParty[1]/cac:Party[1]
 */
export function parseXPathSegments(xpath: string): XPathSegment[] {
    const cleaned = xpath
        .replace(/Q\{[^}]*\}/g, '')
        .replace(/\[\s*namespace-uri\(\)\s*=\s*(['"])[^'"]*\1\s*\]/g, '');
    const segments: XPathSegment[] = [];
    for (const part of cleaned.split('/')) {
        if (!part || part.startsWith('@')) {
            continue;
        }
        const m = part.match(/^(?:[\w*.-]+:)?([A-Za-z_][\w.-]*)(?:\[(\d+)\])?/);
        if (m) {
            segments.push({ elementName: m[1], index: m[2] ? parseInt(m[2], 10) : 1 });
        }
    }
    return segments;
}

/**
 * Walks the XPath from the root, picking the Nth child element with the
 * given name at each step, and returns the deepest element it could reach.
 */
export function resolveElementFromXPath(xpath: string, index: ElementIndex): number | undefined {
    const segments = parseXPathSegments(xpath);
    let current = -1;
    let found: number | undefined;
    for (const segment of segments) {
        const candidates = (index.children.get(current) ?? [])
            .filter(i => localName(index.elements[i].name) === segment.elementName);
        const next = candidates[segment.index - 1];
        if (next === undefined) {
            break;
        }
        current = next;
        found = next;
    }
    return found;
}
