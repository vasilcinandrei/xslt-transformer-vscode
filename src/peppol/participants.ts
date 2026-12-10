import { block, firstText, partyCountry, headerView } from '../rules/facts';
import { decodeXmlEntities } from '../utils/xmlScan';
import { UblDocumentInfo } from '../validation/types';

export interface PeppolParty {
    role: 'sender' | 'receiver';
    /** UBL element the party was read from, e.g. AccountingSupplierParty */
    element?: string;
    /** EAS scheme from cbc:EndpointID/@schemeID, e.g. "0208" */
    scheme?: string;
    value?: string;
    /** Peppol participant identifier value, e.g. "0208:1035904075" */
    participantId?: string;
    name?: string;
    country?: string;
    /** Makes a lookup pointless (no or malformed EndpointID) */
    problem?: string;
    /** Doubts about the identifier (format, check digit, unknown scheme); it is still looked up */
    warnings: string[];
}

export interface PeppolDocument {
    rootElement: string;
    customizationId?: string;
    profileId?: string;
    /** busdox-docid-qns::<namespace>::<root>##<CustomizationID>::2.1 */
    documentTypeId?: string;
    /** cenbii-procid-ubl::<ProfileID> */
    processId?: string;
    sender: PeppolParty;
    receiver: PeppolParty;
}

/** Sending and receiving party elements per UBL document type (first match wins). */
const PARTY_ELEMENTS: Record<string, [string[], string[]]> = {
    Invoice: [['AccountingSupplierParty'], ['AccountingCustomerParty']],
    CreditNote: [['AccountingSupplierParty'], ['AccountingCustomerParty']],
    Order: [['BuyerCustomerParty'], ['SellerSupplierParty']],
    OrderChange: [['BuyerCustomerParty'], ['SellerSupplierParty']],
    OrderCancellation: [['BuyerCustomerParty'], ['SellerSupplierParty']],
    OrderResponse: [['SellerSupplierParty'], ['BuyerCustomerParty']],
    DespatchAdvice: [['DespatchSupplierParty'], ['DeliveryCustomerParty']],
    Catalogue: [['ProviderParty', 'SellerSupplierParty'], ['ReceiverParty', 'ContractorCustomerParty']],
    ApplicationResponse: [['SenderParty'], ['ReceiverParty']],
};
const DEFAULT_PARTIES: [string[], string[]] = [
    ['AccountingSupplierParty', 'SellerSupplierParty', 'SenderParty'],
    ['AccountingCustomerParty', 'BuyerCustomerParty', 'ReceiverParty'],
];

function readParty(content: string, role: PeppolParty['role'], candidates: string[]): PeppolParty {
    for (const element of candidates) {
        const party = block(content, element);
        if (!party) {
            continue;
        }
        const result: PeppolParty = {
            role,
            element,
            warnings: [],
            name: firstText(block(party, 'PartyName') ?? '', 'Name') ?? firstText(block(party, 'PartyLegalEntity') ?? '', 'RegistrationName'),
            country: partyCountry(party),
        };
        const endpoint = party.match(/<(?:[\w.-]+:)?EndpointID\b([^>]*)>([^<]*)</);
        if (!endpoint) {
            result.problem = 'No cbc:EndpointID, so this party cannot be addressed on the Peppol network.';
            return result;
        }
        const scheme = endpoint[1].match(/schemeID\s*=\s*(?:"([^"]*)"|'([^']*)')/);
        result.scheme = scheme ? decodeXmlEntities(scheme[1] ?? scheme[2]).trim() : undefined;
        result.value = decodeXmlEntities(endpoint[2]).trim();
        if (!result.scheme) {
            result.problem = 'cbc:EndpointID has no schemeID (the Peppol EAS code, e.g. 0208 or 9930).';
        } else if (!/^\d{4}$/.test(result.scheme)) {
            result.problem = `schemeID "${result.scheme}" is not a Peppol EAS code (four digits, e.g. 0208 or 9930).`;
        } else if (!result.value) {
            result.problem = 'cbc:EndpointID is empty.';
        } else {
            result.participantId = `${result.scheme}:${result.value}`;
            result.warnings.push(...checkIdentifier(result.scheme, result.value));
        }
        return result;
    }
    return { role, warnings: [], problem: `No ${candidates.join(' / ')} element found.` };
}

/** EAS codes (Peppol code list) known to this version; newer codes only get a warning. */
const EAS_CODES = new Set((
    '0002 0007 0009 0037 0060 0088 0096 0097 0106 0130 0135 0142 0147 0151 0154 0158 0170 0177 0183 0184 0188 0190 0191 0192 0193 ' +
    '0194 0195 0196 0198 0199 0200 0201 0202 0203 0204 0205 0208 0209 0210 0211 0212 0213 0215 0216 0217 0218 0219 0220 0221 0225 ' +
    '0230 0235 0240 0244 9901 9910 9913 9914 9915 9918 9919 9920 9922 9923 9924 9925 9926 9927 9928 9929 9930 9931 9932 9933 ' +
    '9934 9935 9936 9937 9938 9939 9940 9941 9942 9943 9944 9945 9946 9947 9948 9949 9950 9951 9952 9953 9957 9959'
).split(' '));

const weighted = (digits: string, weights: number[]) => weights.reduce((sum, w, i) => sum + w * Number(digits[i]), 0);
function luhn(digits: string): boolean {
    let sum = 0;
    for (let i = 0; i < digits.length; i++) {
        let d = Number(digits[digits.length - 1 - i]);
        if (i % 2 === 1) {
            d *= 2;
            if (d > 9) {
                d -= 9;
            }
        }
        sum += d;
    }
    return sum % 10 === 0;
}

/** Format checks for the most used schemes: [description, test]. */
const FORMATS: Record<string, [string, (v: string) => boolean]> = {
    '0192': ['a Norwegian organisation number (9 digits with a check digit)', v => {
        if (!/^\d{9}$/.test(v)) {
            return false;
        }
        const r = 11 - (weighted(v, [3, 2, 7, 6, 5, 4, 3, 2]) % 11);
        return (r === 11 ? 0 : r) === Number(v[8]);
    }],
    '0208': ['a Belgian enterprise number (10 digits with a check number)', v => /^[01]\d{9}$/.test(v) && 97 - (Number(v.slice(0, 8)) % 97) === Number(v.slice(8))],
    '0088': ['a GLN (13 digits with a check digit)', v => /^\d{13}$/.test(v) && (10 - (weighted(v, [1, 3, 1, 3, 1, 3, 1, 3, 1, 3, 1, 3]) % 10)) % 10 === Number(v[12])],
    '0007': ['a Swedish organisation number (10 digits with a check digit)', v => /^\d{10}$/.test(v) && luhn(v)],
    '0009': ['a French SIRET (14 digits)', v => /^\d{14}$/.test(v)],
    '0002': ['a French SIREN (9 digits)', v => /^\d{9}$/.test(v)],
    '0106': ['a Dutch KvK number (8 digits)', v => /^\d{8}$/.test(v)],
    '0190': ['a Dutch OIN (20 digits)', v => /^\d{20}$/.test(v)],
    '0184': ['a Danish CVR number (8 digits, or 10 for DIGSTORG)', v => /^\d{8}(\d{2})?$/.test(v)],
    '0151': ['an Australian ABN (11 digits)', v => /^\d{11}$/.test(v)],
    '0060': ['a DUNS number (9 digits)', v => /^\d{9}$/.test(v)],
    '9930': ['a German VAT number (DE + 9 digits)', v => /^DE\d{9}$/i.test(v)],
    '9925': ['a Belgian VAT number (BE + 10 digits)', v => /^BE[01]\d{9}$/i.test(v)],
};

/** Doubts about an EndpointID: unknown scheme, spaces, or a value that doesn't fit the scheme. */
export function checkIdentifier(scheme: string, value: string): string[] {
    const warnings: string[] = [];
    if (!EAS_CODES.has(scheme)) {
        warnings.push(`schemeID ${scheme} is not in the Peppol EAS code list known to this version.`);
    }
    if (/\s/.test(value)) {
        warnings.push('The identifier contains spaces; Peppol identifiers normally don\'t.');
    }
    const format = FORMATS[scheme];
    if (format && !format[1](value.replace(/\s/g, ''))) {
        warnings.push(`"${value}" doesn't look like ${format[0]}.`);
    }
    return warnings;
}

/** Reads what a Peppol lookup needs: parties, document type and process. */
export function extractPeppolDocument(content: string, docInfo: UblDocumentInfo): PeppolDocument {
    const head = headerView(content);
    const [senders, receivers] = PARTY_ELEMENTS[docInfo.rootElement] ?? DEFAULT_PARTIES;
    const customizationId = firstText(head, 'CustomizationID');
    const profileId = firstText(head, 'ProfileID');
    return {
        rootElement: docInfo.rootElement,
        customizationId,
        profileId,
        documentTypeId: customizationId
            ? `busdox-docid-qns::${docInfo.namespace}::${docInfo.rootElement}##${customizationId}::2.1`
            : undefined,
        processId: profileId ? `cenbii-procid-ubl::${profileId}` : undefined,
        sender: readParty(head, 'sender', senders),
        receiver: readParty(head, 'receiver', receivers),
    };
}
