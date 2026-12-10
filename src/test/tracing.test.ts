import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { instrumentStylesheetText, instrumentStylesheets, parseTracedOutput, transferTraces, TRACE_NS } from '../tracing/xsltTracer';
import { mapIssuesToXsltSource } from '../tracing/errorTraceMapper';
import { scanStartTags } from '../tracing/xmlTokenizer';

const XSL = `<?xml version="1.0"?>
<!-- <not:atag> -->
<xsl:stylesheet version="2.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform"
    xmlns:cbc="urn:cbc" xmlns:xs="http://www.w3.org/2001/XMLSchema">
  <xsl:include href="common.xsl"/>
  <data:lookup xmlns:data="urn:data"><data:row/></data:lookup>
  <xsl:template match="/">
    <xsl:variable name="ids" as="element()*"><cbc:ID>1</cbc:ID><cbc:ID>2</cbc:ID></xsl:variable>
    <Root attr="a > b">
      <xsl:choose><xsl:when test="true()"><cbc:Note/></xsl:when></xsl:choose>
      <xsl:copy-of select="$ids"/>
    </Root>
  </xsl:template>
</xsl:stylesheet>`;

test('instrumentation adds trace attributes without adding lines', () => {
    const mainPath = path.resolve('/proj/main.xsl');
    const out = instrumentStylesheetText(XSL, 3, mainPath);
    assert.equal(out.split('\n').length, XSL.split('\n').length);
    assert.match(out, /<cbc:ID ublvtrace:t="3:8">1<\/cbc:ID><cbc:ID ublvtrace:t="3:8">2/);
    assert.match(out, /<Root attr="a > b" ublvtrace:t="3:9">/);
    assert.match(out, /<cbc:Note ublvtrace:t="3:10"\/>/);
    // Top-level user data and comments are left alone
    assert.match(out, /<data:lookup xmlns:data="urn:data"><data:row\/><\/data:lookup>/);
    assert.match(out, /<!-- <not:atag> -->/);
    // Root gets xml:base (relative URIs keep resolving) and the trace namespace
    assert.ok(out.includes(`<xsl:stylesheet xml:base="${pathToFileURL(mainPath)}" xmlns:ublvtrace="urn:x-ubl-validator:trace" version`));
});

test('simplified stylesheets are not instrumented', () => {
    const lre = '<Invoice xsl:version="2.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform"><a/></Invoice>';
    const out = instrumentStylesheetText(lre, 0, '/p/s.xsl');
    assert.doesNotMatch(out, /ublvtrace/);
});

test('includes are instrumented recursively and errors map back to original paths', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-test-'));
    try {
        fs.writeFileSync(path.join(dir, 'main.xsl'), XSL);
        fs.writeFileSync(path.join(dir, 'common.xsl'),
            '<xsl:stylesheet version="2.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform"><xsl:template name="t"><x/></xsl:template></xsl:stylesheet>');
        const inst = instrumentStylesheets(path.join(dir, 'main.xsl'));
        try {
            assert.equal(inst.files.length, 2);
            const main = fs.readFileSync(inst.mainPath, 'utf8');
            const includeHref = scanStartTags(main).find(t => t.localName === 'include')!.attributes[0].value;
            assert.ok(includeHref.startsWith('file:') && includeHref.includes(inst.tempDir.split(path.sep).pop()!));
            const included = fs.readFileSync(new URL(includeHref), 'utf8');
            assert.match(included, /<x ublvtrace:t="1:1"\/>/);
            const msg = inst.mapMessage(`error: ${pathToFileURL(inst.mainPath)}:7: boom`);
            assert.equal(msg, `error: ${path.join(dir, 'main.xsl')}:7: boom`);
            // Saxon cites the original through xml:base, in Java's file:/ form
            const viaBase = inst.mapMessage(`error: file:${pathToFileURL(path.join(dir, 'main.xsl')).pathname}:3: x`);
            assert.equal(viaBase, `error: ${path.join(dir, 'main.xsl')}:3: x`);
        } finally {
            inst.cleanup();
        }
        assert.ok(!fs.existsSync(inst.tempDir));
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('error messages map back to original paths with special characters', () => {
    // Java writes file URIs without percent-encoding "~", spaces aside, or non-ASCII letters
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'Facturé ~1 '));
    try {
        fs.writeFileSync(path.join(dir, 'main.xsl'), XSL.replace('<xsl:include href="common.xsl"/>', ''));
        const inst = instrumentStylesheets(path.join(dir, 'main.xsl'));
        try {
            const javaStyle = 'file:' + decodeURIComponent(pathToFileURL(inst.mainPath).pathname);
            assert.equal(inst.mapMessage(`error: ${javaStyle}:2: x`), `error: ${path.join(dir, 'main.xsl')}:2: x`);
        } finally {
            inst.cleanup();
        }
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('parseTracedOutput removes trace attributes Saxon wrapped onto their own lines', () => {
    const raw = [
        `<Invoice xmlns="urn:inv"`,
        `         xmlns:t="${TRACE_NS}"`,
        '         t:t="0:5">',
        '   <cbc:EndpointID schemeID="0106"',
        '                   t:t="0:9">1</cbc:EndpointID>',
        '</Invoice>',
    ].join('\n');
    const { cleanOutput, traceEntries } = parseTracedOutput(raw, ['/a.xsl']);
    assert.equal(cleanOutput, '<Invoice xmlns="urn:inv">\n   <cbc:EndpointID schemeID="0106">1</cbc:EndpointID>\n</Invoice>');
    assert.deepEqual(traceEntries.map(e => [e.outputLine, e.sourceLine, e.elementName]), [[1, 5, 'Invoice'], [2, 9, 'cbc:EndpointID']]);
});

test('parseTracedOutput strips trace attributes and records element lines', () => {
    const raw = [
        '<?xml version="1.0"?>',
        `<Invoice xmlns="urn:inv" xmlns:t="${TRACE_NS}" t:t="0:5">`,
        '   <cbc:ID t:t="1:12">A</cbc:ID>',
        '</Invoice>',
    ].join('\n');
    const { cleanOutput, traceEntries } = parseTracedOutput(raw, ['/a.xsl', '/b.xsl']);
    assert.equal(cleanOutput, '<?xml version="1.0"?>\n<Invoice xmlns="urn:inv">\n   <cbc:ID>A</cbc:ID>\n</Invoice>');
    assert.deepEqual(traceEntries, [
        { outputLine: 2, endLine: 2, sourceFile: '/a.xsl', sourceLine: 5, elementName: 'Invoice' },
        { outputLine: 3, endLine: 3, sourceFile: '/b.xsl', sourceLine: 12, elementName: 'cbc:ID' },
    ]);
});

test('trace-like text in content, comments and CDATA is left alone', () => {
    // e.g. serialize() of a traced element: the attribute text is escaped content, not markup
    const raw = [
        `<out xmlns:t="${TRACE_NS}" t:t="0:2">`,
        '<s>&lt;a t:t="0:9"/&gt;</s>',
        '<!-- <x t:t="0:7"> -->',
        '<![CDATA[<y t:t="0:8">]]>',
        '<b t:t="0:3"/></out>',
    ].join('\n');
    const { cleanOutput, traceEntries, elements } = parseTracedOutput(raw, ['/a.xsl']);
    assert.equal(cleanOutput, raw.replace(` xmlns:t="${TRACE_NS}" t:t="0:2"`, '').replace(' t:t="0:3"', ''));
    assert.deepEqual(traceEntries.map(e => [e.elementName, e.sourceLine]), [['out', 2], ['b', 3]]);
    assert.deepEqual(elements.map(e => [e.name, e.parent]), [['out', -1], ['s', 0], ['b', 0]]);
});

test('scanning a large output takes linear time', () => {
    const n = 200_000;
    const raw = `<r xmlns:t="${TRACE_NS}">` + '<e t:t="0:1">x</e>\n'.repeat(n) + '</r>';
    const started = Date.now();
    const { traceEntries } = parseTracedOutput(raw, ['/a.xsl']);
    assert.equal(traceEntries.length, n);
    assert.ok(Date.now() - started < 3000, `took ${Date.now() - started}ms`);
});

test('traces move onto the real output by element order, and are dropped when the structure differs', () => {
    const traced = parseTracedOutput(`<a xmlns:t="${TRACE_NS}" t:t="0:4"><b t:t="0:5"/><c/></a>`, ['/s.xsl']);
    // The real output wraps differently; element order is what counts
    const moved = transferTraces(traced, '<?xml version="1.0"?>\n<a>\n  <b/>\n  <c/>\n</a>');
    assert.ok(moved);
    assert.deepEqual(moved!.traceEntries.map(e => [e.elementName, e.outputLine, e.sourceLine]), [['a', 2, 4], ['b', 3, 5]]);
    assert.equal(moved!.elements[2].trace, undefined);
    assert.equal(transferTraces(traced, '<a><b/></a>'), undefined, 'element missing');
    assert.equal(transferTraces(traced, '<a><c/><b/></a>'), undefined, 'elements swapped');
});

test('issues on untraced elements link to the enclosing traced element; root issues move to their element', () => {
    const output = [
        '<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2">',
        '<cac:Party><cbc:Dyn>1</cbc:Dyn></cac:Party>',
        '<cac:LegalMonetaryTotal><cbc:PayableAmount>5</cbc:PayableAmount></cac:LegalMonetaryTotal>',
        '</Invoice>',
    ].join('\n');
    const traced = parseTracedOutput(output.replace('<cac:Party>', `<cac:Party xmlns:t="${TRACE_NS}" t:t="0:20">`)
        .replace('<cbc:PayableAmount>', `<cbc:PayableAmount xmlns:t="${TRACE_NS}" t:t="0:30">`), ['/s.xsl']);
    const moved = transferTraces(traced, output)!;
    const base = { column: 0, severity: 0, source: 'xsd' };
    const [dyn, root, nowhere] = mapIssuesToXsltSource([
        { ...base, line: 2, message: 'bad', element: 2 },
        { ...base, line: 1, message: '[BR-CO-16] Amount due', ruleId: 'BR-CO-16', element: 0 },
        { ...base, line: 9, message: 'somewhere' },
    ], moved.traceEntries, moved.elements);
    assert.deepEqual([dyn.xsltSourceLine, dyn.xsltEnclosing], [20, true]);
    assert.deepEqual([root.line, root.xsltSourceLine, root.xsltEnclosing], [3, 30, undefined]);
    assert.equal(nowhere.xsltSourceLine, undefined, 'no link rather than a wrong one');
});

test('stylesheets in other encodings are instrumented without corrupting text', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-enc-'));
    try {
        const latin1 = path.join(dir, 'latin1.xsl');
        fs.writeFileSync(latin1, Buffer.from('<?xml version="1.0" encoding="ISO-8859-1"?>\n<xsl:stylesheet version="2.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform"><xsl:template match="/"><out>Café £</out></xsl:template></xsl:stylesheet>', 'latin1'));
        const utf16 = path.join(dir, 'utf16.xsl');
        fs.writeFileSync(utf16, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('<?xml version="1.0" encoding="UTF-16"?><xsl:stylesheet version="2.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform"><xsl:template match="/"><out>Ωmega</out></xsl:template></xsl:stylesheet>', 'utf16le')]));
        for (const [file, text] of [[latin1, 'Café £'], [utf16, 'Ωmega']]) {
            const inst = instrumentStylesheets(file);
            try {
                const copy = fs.readFileSync(inst.mainPath, 'utf8');
                assert.ok(copy.includes(`<out ublvtrace:t="0:`) && copy.includes(text), copy);
                assert.match(copy, /encoding="UTF-8"/);
            } finally {
                inst.cleanup();
            }
        }
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('Saxon messages naming a temp module by file name show the original name', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-name-'));
    try {
        fs.writeFileSync(path.join(dir, 'term.xsl'), XSL.replace('<xsl:include href="common.xsl"/>', ''));
        const inst = instrumentStylesheets(path.join(dir, 'term.xsl'));
        try {
            assert.equal(inst.mapMessage('Processing terminated at line 4 in 0-term.xsl'), 'Processing terminated at line 4 in term.xsl');
        } finally {
            inst.cleanup();
        }
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('an unreadable stylesheet leaves no temp folder behind', () => {
    const before = fs.readdirSync(os.tmpdir()).filter(f => f.startsWith('ubl-trace-')).length;
    assert.throws(() => instrumentStylesheets(path.join(os.tmpdir(), 'does-not-exist.xsl')));
    assert.equal(fs.readdirSync(os.tmpdir()).filter(f => f.startsWith('ubl-trace-')).length, before);
});
