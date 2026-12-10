import { DocumentFacts } from './types';
import { decodeXmlEntities } from '../utils/xmlScan';

const P = '(?:[\\w.-]+:)?';

/**
 * The document without what can hide or fake header values: comments,
 * UBLExtensions (signatures may contain their own cbc:ID or CustomizationID)
 * and the base64 content of embedded attachments (which can be megabytes and
 * come before the parties). Linear in the document size.
 */
export function headerView(content: string): string {
    return content
        .replace(/<!--[\s\S]*?-->/g, '')
        .replace(new RegExp(`<${P}UBLExtensions\\b[\\s\\S]*?</${P}UBLExtensions\\s*>`), '')
        .replace(new RegExp(`(<${P}EmbeddedDocumentBinaryObject\\b[^>]*>)[^<]*`, 'g'), '$1');
}

export function firstText(content: string, localName: string): string | undefined {
    const m = content.match(new RegExp(`<${P}${localName}\\b[^>]*>([^<]*)</${P}${localName}>`));
    const v = m && decodeXmlEntities(m[1]).trim();
    return v || undefined;
}

export function block(content: string, localName: string): string | undefined {
    const open = content.search(new RegExp(`<${P}${localName}[\\s>]`));
    if (open < 0) {
        return undefined;
    }
    const closeRe = new RegExp(`</${P}${localName}\\s*>`, 'g');
    closeRe.lastIndex = open;
    const close = closeRe.exec(content);
    return content.slice(open, close ? close.index : undefined);
}

/** Country of a party: postal address first, then the VAT number prefix (EL → GR). */
export function partyCountry(party: string | undefined): string | undefined {
    if (!party) {
        return undefined;
    }
    const address = block(party, 'PostalAddress');
    const country = address?.match(new RegExp(`<${P}Country\\b[^>]*>\\s*<${P}IdentificationCode\\b[^>]*>\\s*([A-Za-z]{2})\\s*<`));
    if (country) {
        return country[1].toUpperCase();
    }
    // Only a VAT number starts with a country code (other tax schemes, e.g. Norway's
    // "Foretaksregisteret", don't)
    const schemes = party.match(new RegExp(`<${P}PartyTaxScheme\\b[\\s\\S]*?</${P}PartyTaxScheme\\s*>`, 'g')) ?? [];
    const vatScheme = schemes.find(s => {
        const id = firstText(block(s, 'TaxScheme') ?? '', 'ID');
        return id === undefined || /^VAT$/i.test(id);
    });
    const vat = vatScheme && firstText(vatScheme, 'CompanyID');
    const prefix = vat?.match(/^([A-Za-z]{2})/)?.[1].toUpperCase();
    return prefix === 'EL' ? 'GR' : prefix;
}

/** Reads the values that decide which business rules apply. */
export function extractFacts(content: string, rootElement: string): DocumentFacts {
    const head = headerView(content);
    return {
        rootElement,
        customizationId: firstText(head, 'CustomizationID'),
        profileId: firstText(head, 'ProfileID'),
        sellerCountry: partyCountry(block(head, 'AccountingSupplierParty') ?? block(head, 'SellerSupplierParty')),
        buyerCountry: partyCountry(block(head, 'AccountingCustomerParty') ?? block(head, 'BuyerCustomerParty')),
    };
}
