import { UblDocumentInfo } from './types';
import { scanStartTags } from '../tracing/xmlTokenizer';

const UBL_21_NS = 'urn:oasis:names:specification:ubl:schema:xsd:';

const UBL_DOCUMENT_TYPES: Record<string, string> = {
    'ApplicationResponse': 'ApplicationResponse-2',
    'AttachedDocument': 'AttachedDocument-2',
    'AwardedNotification': 'AwardedNotification-2',
    'BillOfLading': 'BillOfLading-2',
    'CallForTenders': 'CallForTenders-2',
    'Catalogue': 'Catalogue-2',
    'CatalogueDeletion': 'CatalogueDeletion-2',
    'CatalogueItemSpecificationUpdate': 'CatalogueItemSpecificationUpdate-2',
    'CataloguePricingUpdate': 'CataloguePricingUpdate-2',
    'CatalogueRequest': 'CatalogueRequest-2',
    'CertificateOfOrigin': 'CertificateOfOrigin-2',
    'ContractAwardNotice': 'ContractAwardNotice-2',
    'ContractNotice': 'ContractNotice-2',
    'CreditNote': 'CreditNote-2',
    'DebitNote': 'DebitNote-2',
    'DespatchAdvice': 'DespatchAdvice-2',
    'DigitalAgreement': 'DigitalAgreement-2',
    'DigitalCapability': 'DigitalCapability-2',
    'DocumentStatus': 'DocumentStatus-2',
    'DocumentStatusRequest': 'DocumentStatusRequest-2',
    'EnquiryResponse': 'EnquiryResponse-2',
    'Enquiry': 'Enquiry-2',
    'ExceptionCriteria': 'ExceptionCriteria-2',
    'ExceptionNotification': 'ExceptionNotification-2',
    'ExpressionOfInterestRequest': 'ExpressionOfInterestRequest-2',
    'ExpressionOfInterestResponse': 'ExpressionOfInterestResponse-2',
    'ForecastRevision': 'ForecastRevision-2',
    'Forecast': 'Forecast-2',
    'FreightInvoice': 'FreightInvoice-2',
    'FulfilmentCancellation': 'FulfilmentCancellation-2',
    'GoodsItemItinerary': 'GoodsItemItinerary-2',
    'GuaranteeCertificate': 'GuaranteeCertificate-2',
    'InstructionForReturns': 'InstructionForReturns-2',
    'InventoryReport': 'InventoryReport-2',
    'Invoice': 'Invoice-2',
    'ItemInformationRequest': 'ItemInformationRequest-2',
    'Order': 'Order-2',
    'OrderCancellation': 'OrderCancellation-2',
    'OrderChange': 'OrderChange-2',
    'OrderResponse': 'OrderResponse-2',
    'OrderResponseSimple': 'OrderResponseSimple-2',
    'PackingList': 'PackingList-2',
    'PriorInformationNotice': 'PriorInformationNotice-2',
    'ProductActivity': 'ProductActivity-2',
    'Quotation': 'Quotation-2',
    'ReceiptAdvice': 'ReceiptAdvice-2',
    'Reminder': 'Reminder-2',
    'RemittanceAdvice': 'RemittanceAdvice-2',
    'RequestForQuotation': 'RequestForQuotation-2',
    'RetailEvent': 'RetailEvent-2',
    'SelfBilledCreditNote': 'SelfBilledCreditNote-2',
    'SelfBilledInvoice': 'SelfBilledInvoice-2',
    'Statement': 'Statement-2',
    'StockAvailabilityReport': 'StockAvailabilityReport-2',
    'Tender': 'Tender-2',
    'TendererQualification': 'TendererQualification-2',
    'TendererQualificationResponse': 'TendererQualificationResponse-2',
    'TenderReceipt': 'TenderReceipt-2',
    'TenderStatus': 'TenderStatus-2',
    'TenderStatusRequest': 'TenderStatusRequest-2',
    'TenderWithdrawal': 'TenderWithdrawal-2',
    'TradeItemLocationProfile': 'TradeItemLocationProfile-2',
    'TransportationStatus': 'TransportationStatus-2',
    'TransportationStatusRequest': 'TransportationStatusRequest-2',
    'TransportExecutionPlan': 'TransportExecutionPlan-2',
    'TransportExecutionPlanRequest': 'TransportExecutionPlanRequest-2',
    'TransportProgressStatus': 'TransportProgressStatus-2',
    'TransportProgressStatusRequest': 'TransportProgressStatusRequest-2',
    'TransportServiceDescription': 'TransportServiceDescription-2',
    'TransportServiceDescriptionRequest': 'TransportServiceDescriptionRequest-2',
    'UnawardedNotification': 'UnawardedNotification-2',
    'UnsubscribeFromProcedureRequest': 'UnsubscribeFromProcedureRequest-2',
    'UnsubscribeFromProcedureResponse': 'UnsubscribeFromProcedureResponse-2',
    'UtilityStatement': 'UtilityStatement-2',
    'Waybill': 'Waybill-2',
    'WeightStatement': 'WeightStatement-2',
};

const INVOICE_OR_CREDIT_NOTE = new Set(['Invoice', 'CreditNote']);

export function isUblRootElement(localName: string): boolean {
    return Object.prototype.hasOwnProperty.call(UBL_DOCUMENT_TYPES, localName);
}

const SBDH_NS = 'http://www.unece.org/cefact/namespaces/StandardBusinessDocumentHeader';

/**
 * Detects a UBL 2.x document from its root element: the local name must be a
 * UBL document type and its namespace must be the matching UBL namespace.
 * A document inside a Peppol envelope (SBDH StandardBusinessDocument) is
 * detected too, with `wrapped` set.
 */
export function detectUblDocumentFromContent(content: string): UblDocumentInfo | null {
    // The root start tag is near the top; don't scan huge documents in full
    const tags = scanStartTags(content.substring(0, 64 * 1024));
    let root = tags[0];
    let wrapped = false;
    if (root && root.localName === 'StandardBusinessDocument' && root.namespace === SBDH_NS) {
        root = tags.find(t => t.ancestors.length === 1 && t.localName !== 'StandardBusinessDocumentHeader')!;
        wrapped = true;
    }
    if (!root) {
        return null;
    }

    const rootElement = root.localName;
    const xsdName = UBL_DOCUMENT_TYPES[rootElement];
    if (!xsdName) {
        return null;
    }

    const namespace = `${UBL_21_NS}${rootElement}-2`;
    if (root.namespace !== namespace) {
        return null;
    }

    return {
        rootElement,
        namespace,
        documentType: xsdName,
        isInvoiceOrCreditNote: INVOICE_OR_CREDIT_NOTE.has(rootElement),
        ...(wrapped ? { wrapped } : {}),
    };
}

/**
 * The UBL payload of an SBDH envelope as a document of its own. Everything
 * outside the payload is blanked out with spaces (line breaks kept), so line
 * and column numbers stay those of the original file. Other content is
 * returned unchanged.
 */
export function unwrapSbdh(content: string): string {
    const tags = scanStartTags(content.substring(0, 64 * 1024));
    const root = tags[0];
    if (!root || root.localName !== 'StandardBusinessDocument' || root.namespace !== SBDH_NS) {
        return content;
    }
    const payload = tags.find(t => t.ancestors.length === 1 && t.localName !== 'StandardBusinessDocumentHeader');
    const end = content.lastIndexOf('</');
    if (!payload || end <= payload.start) {
        return content;
    }
    const blank = (s: string) => s.replace(/[^\r\n]/g, ' ');
    // Namespaces declared on the envelope stay in scope for the payload
    const inherited = root.attributes.filter(a => a.name === 'xmlns' || a.name.startsWith('xmlns:'))
        .filter(a => !payload.attributes.some(p => p.name === a.name))
        .map(a => ` ${a.name}="${a.value.replace(/"/g, '&quot;')}"`).join('');
    const nameEnd = payload.start + 1 + payload.name.length;
    let before = blank(content.slice(0, payload.start));
    // Make room for the inherited declarations in the blanked text before the payload, so columns don't shift
    const spaces = before.length - before.trimEnd().length;
    if (inherited && spaces >= inherited.length && !/[\r\n]/.test(before.slice(before.length - inherited.length))) {
        before = before.slice(0, before.length - inherited.length);
    }
    return before + content.slice(payload.start, nameEnd) + inherited + content.slice(nameEnd, end) + blank(content.slice(end));
}
