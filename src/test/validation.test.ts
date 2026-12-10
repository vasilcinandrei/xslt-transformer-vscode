import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { detectUblDocumentFromContent } from '../validation/documentDetector';
import { parseXsdIssues } from '../validation/xsdValidator';
import { parseSvrlOutputFromContent } from '../validation/svrlParser';
import { parseJavaMajorVersion } from '../utils/javaRunner';

const INV_NS = 'urn:oasis:names:specification:ubl:schema:xsd:Invoice-2';

test('detects UBL documents by root element and namespace', () => {
    assert.equal(detectUblDocumentFromContent(`<?xml version="1.0"?>\n<!-- c -->\n<Invoice xmlns="${INV_NS}"/>`)?.rootElement, 'Invoice');
    assert.equal(detectUblDocumentFromContent(`<ubl:CreditNote xmlns:ubl="urn:oasis:names:specification:ubl:schema:xsd:CreditNote-2">`)?.isInvoiceOrCreditNote, true);
    assert.equal(detectUblDocumentFromContent('<Invoice>'), null, 'no namespace');
    assert.equal(detectUblDocumentFromContent('<Order xmlns="urn:something-else">'), null, 'wrong namespace');
    assert.equal(detectUblDocumentFromContent('<catalog/>'), null);
});

test('parses XSD issue lines and shortens UBL namespaces', () => {
    const issues = parseXsdIssues([
        "12\t9\terror\tcvc-complex-type.2.4.a: Invalid content was found starting with element 'cbc:Note'. One of '{\"urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2\":IssueDate}' is expected.",
        '3\t1\twarning\tsomething',
        'garbage',
    ].join('\n'));
    assert.equal(issues.length, 2);
    assert.equal(issues[0].line, 12);
    assert.equal(issues[0].message, 'Unexpected element cbc:Note. Expected here: cbc:IssueDate (a required element is missing, or elements are in the wrong order).');
    assert.equal(issues[0].ruleId, 'cvc-complex-type.2.4.a');
    assert.equal(issues[1].severity, 1);
});

test('maps SVRL failed asserts to source lines via the XPath location', () => {
    const source = [
        `<Invoice xmlns="${INV_NS}" xmlns:cac="c" xmlns:cbc="b">`,
        '  <cac:InvoiceLine>',
        '    <cbc:ID>1</cbc:ID>',
        '  </cac:InvoiceLine>',
        '  <cac:InvoiceLine>',
        '    <cbc:ID>2</cbc:ID>',
        '  </cac:InvoiceLine>',
        '</Invoice>',
    ].join('\n');
    const svrl = `<svrl:schematron-output xmlns:svrl="http://purl.oclc.org/dsdl/svrl">
      <svrl:failed-assert id="BR-21" flag="fatal" location="/*:Invoice[1]/*:InvoiceLine[2]/*:ID[1]">
        <svrl:text>[BR-21]-Each Invoice line shall have an Invoice line identifier.</svrl:text>
      </svrl:failed-assert>
      <svrl:failed-assert id="W-1" flag="warning" location="/*:Invoice[1]"><svrl:text>warn</svrl:text></svrl:failed-assert>
    </svrl:schematron-output>`;
    const issues = parseSvrlOutputFromContent(svrl, source, 'en16931');
    assert.equal(issues.length, 2);
    assert.equal(issues[0].line, 6);
    assert.equal(issues[0].ruleId, 'BR-21');
    assert.equal(issues[0].severity, 0);
    assert.equal(issues[1].severity, 1);
});

test('parses Java major versions', () => {
    assert.equal(parseJavaMajorVersion('java version "1.8.0_352"'), 8);
    assert.equal(parseJavaMajorVersion('openjdk version "17.0.9" 2023-10-17'), 17);
    assert.equal(parseJavaMajorVersion('openjdk version "21" 2023-09-19'), 21);
    assert.equal(parseJavaMajorVersion('nonsense'), 0);
});

test('declares UTF-8 for content written to temp files', async () => {
    const { declareUtf8 } = await import('../validation/validator');
    assert.equal(declareUtf8('<?xml version="1.0" encoding="ISO-8859-1"?>\n<a/>'), '<?xml version="1.0" encoding="UTF-8"?>\n<a/>');
    assert.equal(declareUtf8("<?xml version='1.0' encoding='windows-1252'?><a/>"), "<?xml version='1.0' encoding='UTF-8'?><a/>");
    assert.equal(declareUtf8('<a/>'), '<a/>');
});

test('SVRL locations resolve to direct children only, with columns, on one-line documents', () => {
    const source = [
        `<Invoice xmlns="${INV_NS}" xmlns:cac="c" xmlns:cbc="b" xmlns:ext="e">`,
        '<ext:UBLExtensions><ext:UBLExtension><cbc:ID>sig</cbc:ID></ext:UBLExtension></ext:UBLExtensions>',
        '<cbc:ID></cbc:ID>',
        '<cac:Item><cac:SellersItemIdentification><cbc:ID></cbc:ID></cac:SellersItemIdentification><cbc:ID>x</cbc:ID></cac:Item>',
        '</Invoice>',
    ].join('\n');
    const svrl = `<svrl:schematron-output xmlns:svrl="http://purl.oclc.org/dsdl/svrl">
      <svrl:failed-assert id="BR-02" flag="fatal" location="/Q{x}Invoice[1]/Q{b}ID[1]"><svrl:text>[BR-02]-An Invoice shall have an Invoice number.</svrl:text></svrl:failed-assert>
      <svrl:failed-assert id="R008" flag="fatal" location="/*:Invoice[1]/*:Item[1]/*:SellersItemIdentification[1]/*:ID[1]"><svrl:text>Value &amp; &lt;empty&gt;</svrl:text></svrl:failed-assert>
    </svrl:schematron-output>`;
    const [br02, r008] = parseSvrlOutputFromContent(svrl, source, 'en16931');
    assert.equal(br02.line, 3, 'the Invoice ID, not the cbc:ID inside UBLExtensions');
    assert.equal(br02.message, '[BR-02] An Invoice shall have an Invoice number.');
    assert.deepEqual([r008.line, r008.column], [4, '<cac:Item><cac:SellersItemIdentification>'.length]);
    assert.equal(r008.message, '[R008] Value & <empty>');
});

test('XSD issues point at the start of the element, and doubled datatype errors are merged', async () => {
    const { buildElementIndex } = await import('../validation/svrlParser');
    const content = `<Invoice xmlns="${INV_NS}"><cbc:IssueDate xmlns:cbc="b">2024-13-45</cbc:IssueDate></Invoice>`;
    const end = content.indexOf('>', content.indexOf('<cbc:IssueDate')) + 2;
    const issues = parseXsdIssues([
        `1\t${end}\terror\tcvc-datatype-valid.1.2.1: '2024-13-45' is not a valid value for 'date'.`,
        `1\t${end}\terror\tcvc-type.3.1.3: The value '2024-13-45' of element 'cbc:IssueDate' is not valid.`,
        '2\t1\tfatal\tXML document structures must start and end within the same entity.',
    ].join('\n'), buildElementIndex(content));
    assert.equal(issues.length, 2);
    assert.deepEqual([issues[0].line, issues[0].column, issues[0].element], [1, content.indexOf('<cbc:IssueDate'), 1]);
    assert.equal(issues[1].ruleId, 'not-well-formed');
    assert.equal(issues[0].ruleId, 'cvc-datatype-valid.1.2.1');
    assert.equal(issues[0].message, "'2024-13-45' is not a valid value for 'date'.");
});

test('XML bytes are decoded by byte order mark or declared encoding', async () => {
    const { decodeXml } = await import('../utils/xmlText');
    assert.equal(decodeXml(Buffer.from('<?xml version="1.0" encoding="ISO-8859-1"?><a>é</a>', 'latin1')), '<?xml version="1.0" encoding="ISO-8859-1"?><a>é</a>');
    assert.equal(decodeXml(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('<a>ü</a>')])), '<a>ü</a>');
    assert.equal(decodeXml(Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from('<a/>', 'utf16le').swap16()])), '<a/>');
    assert.equal(decodeXml(Buffer.from('<a>ü</a>')), '<a>ü</a>');
});

test('documents in a Peppol SBDH envelope are detected and unwrapped without moving lines', async () => {
    const { unwrapSbdh } = await import('../validation/documentDetector');
    const sbd = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<StandardBusinessDocument xmlns="http://www.unece.org/cefact/namespaces/StandardBusinessDocumentHeader" xmlns:cbc="b">',
        '  <StandardBusinessDocumentHeader><HeaderVersion>1.0</HeaderVersion></StandardBusinessDocumentHeader>',
        `  <Invoice xmlns="${INV_NS}"><cbc:ID>1</cbc:ID></Invoice>`,
        '</StandardBusinessDocument>',
    ].join('\n');
    const info = detectUblDocumentFromContent(sbd);
    assert.deepEqual([info?.rootElement, info?.wrapped], ['Invoice', true]);
    const inner = unwrapSbdh(sbd);
    assert.equal(inner.split('\n').length, sbd.split('\n').length);
    assert.equal(inner.split('\n')[3].indexOf('<Invoice'), sbd.split('\n')[3].indexOf('<Invoice'));
    assert.match(inner, /<Invoice xmlns:cbc="b" xmlns=/);
    assert.doesNotMatch(inner, /StandardBusinessDocument|HeaderVersion|<\?xml/);
    assert.equal(detectUblDocumentFromContent(inner)?.wrapped, undefined);
});
