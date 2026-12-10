import { TraceEntry, OutputElement } from './xsltTracer';
import { localName } from '../utils/xmlScan';
import { ValidationIssue } from '../validation/types';
import { isUblRootElement } from '../validation/documentDetector';

export interface TracedIssue extends ValidationIssue {
    xsltSourceFile?: string;
    xsltSourceLine?: number;
    xsltElementName?: string;
    /** The element itself has no trace; the link is to the element it sits in */
    xsltEnclosing?: boolean;
}

/**
 * Static map from Schematron rule IDs to the UBL element(s) they target.
 * Derived from the test expressions in EN16931 and Peppol Schematron rules
 * that evaluate at the Invoice/CreditNote root. Most specific element first.
 */
const RULE_TARGET_ELEMENTS: Record<string, string[]> = {
    // EN16931 BR rules (root-level)
    'BR-01': ['CustomizationID'],
    'BR-02': ['ID'],
    'BR-03': ['IssueDate'],
    'BR-04': ['InvoiceTypeCode', 'CreditNoteTypeCode'],
    'BR-05': ['DocumentCurrencyCode'],
    'BR-06': ['RegistrationName', 'PartyLegalEntity', 'AccountingSupplierParty'],
    'BR-07': ['RegistrationName', 'PartyLegalEntity', 'AccountingCustomerParty'],
    'BR-08': ['PostalAddress', 'AccountingSupplierParty'],
    'BR-09': ['AddressLine', 'PostalAddress', 'AccountingSupplierParty'],
    'BR-10': ['PostalAddress', 'AccountingCustomerParty'],
    'BR-11': ['IdentificationCode', 'Country', 'PostalAddress'],
    'BR-12': ['LineExtensionAmount', 'LegalMonetaryTotal'],
    'BR-13': ['TaxExclusiveAmount', 'LegalMonetaryTotal'],
    'BR-14': ['TaxInclusiveAmount', 'LegalMonetaryTotal'],
    'BR-15': ['PayableAmount', 'LegalMonetaryTotal'],
    'BR-16': ['InvoiceLine', 'CreditNoteLine'],
    'BR-17': ['PayableRoundingAmount', 'LegalMonetaryTotal'],
    'BR-51': ['PrimaryAccountNumberID', 'CardAccount'],
    'BR-52': ['ID', 'AdditionalDocumentReference'],
    'BR-53': ['TaxCurrencyCode', 'TaxAmount', 'TaxTotal'],
    'BR-55': ['EndpointID', 'AccountingSupplierParty'],
    'BR-56': ['CompanyID', 'PartyTaxScheme', 'AccountingSupplierParty'],
    'BR-57': ['IdentificationCode', 'Country', 'DeliveryLocation'],
    'BR-61': ['PaymentMeansCode', 'PaymentMeans'],
    'BR-62': ['EndpointID', 'AccountingSupplierParty'],
    'BR-63': ['EndpointID', 'AccountingCustomerParty'],
    'BR-64': ['LineExtensionAmount', 'InvoiceLine'],
    'BR-65': ['TaxableAmount', 'TaxSubtotal', 'TaxTotal'],
    'BR-66': ['CardAccount', 'PaymentMeans'],
    'BR-67': ['PaymentMandate', 'PaymentMeans'],
    'BR-CO-03': ['TaxPointDate', 'InvoicePeriod'],
    'BR-CO-04': ['PayableAmount', 'LegalMonetaryTotal'],
    'BR-CO-10': ['LineExtensionAmount', 'LegalMonetaryTotal'],
    'BR-CO-11': ['AllowanceTotalAmount', 'LegalMonetaryTotal'],
    'BR-CO-12': ['ChargeTotalAmount', 'LegalMonetaryTotal'],
    'BR-CO-13': ['TaxExclusiveAmount', 'LegalMonetaryTotal'],
    'BR-CO-15': ['TaxInclusiveAmount', 'LegalMonetaryTotal'],
    'BR-CO-16': ['PayableAmount', 'LegalMonetaryTotal'],
    'BR-CO-18': ['TaxSubtotal', 'TaxTotal'],
    'BR-CO-25': ['PaymentDueDate', 'PaymentTerms'],
    'BR-CO-26': ['PrepaidAmount', 'LegalMonetaryTotal'],
    'BR-DEC-09': ['LineExtensionAmount', 'LegalMonetaryTotal'],
    'BR-DEC-10': ['AllowanceTotalAmount', 'LegalMonetaryTotal'],
    'BR-DEC-11': ['ChargeTotalAmount', 'LegalMonetaryTotal'],
    'BR-DEC-12': ['TaxExclusiveAmount', 'LegalMonetaryTotal'],
    'BR-DEC-13': ['TaxAmount', 'TaxTotal'],
    'BR-DEC-14': ['TaxInclusiveAmount', 'LegalMonetaryTotal'],
    'BR-DEC-15': ['TaxAmount', 'TaxTotal'],
    'BR-DEC-16': ['PrepaidAmount', 'LegalMonetaryTotal'],
    'BR-DEC-17': ['PayableRoundingAmount', 'LegalMonetaryTotal'],
    'BR-DEC-18': ['PayableAmount', 'LegalMonetaryTotal'],
    // Peppol root-level rules
    'PEPPOL-EN16931-R001': ['CustomizationID'],
    'PEPPOL-EN16931-R002': ['ProfileID'],
    'PEPPOL-EN16931-R004': ['TaxAmount', 'TaxTotal'],
    'PEPPOL-EN16931-R006': ['TaxAmount', 'TaxTotal'],
    'PEPPOL-EN16931-R007': ['TaxCurrencyCode'],
    'PEPPOL-EN16931-R008': ['DocumentCurrencyCode'],
    'PEPPOL-EN16931-R010': ['EndpointID', 'AccountingCustomerParty'],
    'PEPPOL-EN16931-R020': ['EndpointID', 'AccountingSupplierParty'],
    'PEPPOL-EN16931-R053': ['OrderReference'],
    'PEPPOL-EN16931-R054': ['InvoicePeriod'],
    'PEPPOL-EN16931-R055': ['AccountingCustomerParty'],
    'PEPPOL-EN16931-R061': ['PaymentMeansCode', 'PaymentMeans'],
    'PEPPOL-EN16931-R080': ['TaxSubtotal', 'TaxTotal'],
    'PEPPOL-EN16931-R100': ['Note'],
    'PEPPOL-EN16931-R101': ['Note'],
};

/**
 * Extracts element names to search for, using multiple strategies:
 * 1. Rule ID lookup (most reliable for root-level Schematron rules)
 * 2. Prefixed element names (cbc:X, cac:X)
 * 3. XSD error format
 * 4. UBL-CR path format ("should not include the X Y Z")
 * 5. PascalCase compound words as fallback
 */
function extractErrorElementNames(message: string, ruleId?: string): string[] {
    const names: string[] = [];

    // Strategy 1: Rule ID → known target elements
    if (ruleId && RULE_TARGET_ELEMENTS[ruleId]) {
        names.push(...RULE_TARGET_ELEMENTS[ruleId]);
    }

    // Strategy 2: XSD "Element '{ns}ElementName': ..."
    const xsdMatch = message.match(/Element\s+'(?:\{[^}]*\})?([A-Za-z][A-Za-z0-9_-]*)'/i);
    if (xsdMatch && !names.includes(xsdMatch[1])) {
        names.push(xsdMatch[1]);
    }

    // Strategy 3: Prefixed element names (cbc:X, cac:X)
    const nsRegex = /(?:cbc|cac|ubl|ext):([A-Za-z][A-Za-z0-9_-]*)/g;
    let m: RegExpExecArray | null;
    while ((m = nsRegex.exec(message)) !== null) {
        if (!names.includes(m[1])) {
            names.push(m[1]);
        }
    }

    // Strategy 4: "Expected is ... {ns}ElementName"
    const expectedRegex = /Expected.*?\{[^}]*\}([A-Za-z][A-Za-z0-9_-]*)/g;
    while ((m = expectedRegex.exec(message)) !== null) {
        if (!names.includes(m[1])) {
            names.push(m[1]);
        }
    }

    // Strategy 5: UBL-CR path "should/shall/must not include the X Y Z"
    const crPathMatch = message.match(/(?:should|shall|must) not include the (.+)/i);
    if (crPathMatch) {
        const pathWords = crPathMatch[1]
            .split(/\s+/)
            .filter(w => /^[A-Z][a-zA-Z]{2,}$/.test(w));
        for (let i = pathWords.length - 1; i >= 0; i--) {
            if (!names.includes(pathWords[i])) {
                names.push(pathWords[i]);
            }
        }
    }

    // Strategy 6: PascalCase compound words (e.g. "AccountingSupplierParty")
    if (names.length === 0) {
        const pascalRegex = /\b([A-Z][a-z]+(?:[A-Z][a-z]+)+)\b/g;
        while ((m = pascalRegex.exec(message)) !== null) {
            if (!names.includes(m[1])) {
                names.push(m[1]);
            }
        }
    }

    return names;
}

/**
 * Links validation issues to the stylesheet line that produced the element
 * they are about. Issues reported on the document root for a specific element
 * (e.g. BR-CO-16 for the PayableAmount) are moved to that element first.
 *
 * An element made by xsl:element, xsl:copy or xsl:copy-of has no trace of its
 * own; such issues link to the nearest enclosing element that has one, and
 * say so. Issues that can't be placed get no link rather than a wrong one.
 */
export function mapIssuesToXsltSource(
    issues: ValidationIssue[],
    traceEntries: TraceEntry[],
    elements: OutputElement[]
): TracedIssue[] {
    const byLine = new Map<number, number>();
    elements.forEach((e, i) => {
        byLine.set(e.startLine, i);
        byLine.set(e.endLine, i);
    });

    return issues.map(issue => {
        const traced: TracedIssue = { ...issue };
        let el = issue.element ?? byLine.get(issue.line);

        if (el === undefined || elements[el].parent === -1 || isUblRootElement(localName(elements[el].name))) {
            const names = extractErrorElementNames(issue.message, issue.ruleId).filter(n => !isUblRootElement(n));
            const target = el === undefined
                // e.g. "content of element 'cac:Price' is not complete", reported at its end tag
                ? findElement(elements, names, i => elements[i].startLine <= issue.line, true)
                : findElement(elements, names, () => true, false);
            if (target !== undefined) {
                el = target;
                traced.line = elements[el].startLine;
                traced.column = elements[el].startColumn - 1;
                traced.element = el;
            }
        }
        if (el === undefined) {
            return traced;
        }

        for (let k: number = el; k >= 0; k = elements[k].parent) {
            const t = elements[k].trace;
            if (t !== undefined) {
                const entry = traceEntries[t];
                traced.xsltSourceFile = entry.sourceFile;
                traced.xsltSourceLine = entry.sourceLine;
                traced.xsltElementName = entry.elementName;
                if (k !== el) {
                    traced.xsltEnclosing = true;
                }
                break;
            }
        }
        return traced;
    });
}

/** First (or, with `last`, last) element matching `accept` whose local name is one of `names`, in order of preference. */
function findElement(elements: OutputElement[], names: string[], accept: (i: number) => boolean, last: boolean): number | undefined {
    for (const name of names) {
        let found: number | undefined;
        for (let i = 0; i < elements.length; i++) {
            if (localName(elements[i].name) === name && accept(i)) {
                found = i;
                if (!last) {
                    break;
                }
            }
        }
        if (found !== undefined) {
            return found;
        }
    }
    return undefined;
}
