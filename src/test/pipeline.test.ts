import { test, before, after } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { pathToFileURL } from 'url';
import { JavaHelper, JavaToolError, checkJava, MIN_JAVA_VERSION } from '../utils/javaRunner';
import { transformAndValidate } from '../pipeline/transformAndValidate';
import { ValidationContext } from '../validation/validator';
import { RuleStore } from '../rules/ruleStore';
import { describeToolError } from '../services';

// Transform behaviour against the real Java helper. Skipped without Java 11+.
const root = path.resolve(__dirname, '..', '..');
const example = (f: string) => path.join(root, 'examples', 'ubl', f);
let helper: JavaHelper;
let ctx: ValidationContext;
let javaOk = false;
let tmp: string;

const XSL_OPEN = '<xsl:stylesheet version="3.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform" xmlns:xs="http://www.w3.org/2001/XMLSchema" exclude-result-prefixes="#all">';
function stylesheet(name: string, body: string): string {
    const f = path.join(tmp, name);
    fs.writeFileSync(f, `${XSL_OPEN}\n${body}\n</xsl:stylesheet>`);
    return f;
}

before(async () => {
    const status = await checkJava('java');
    javaOk = status.available && status.version >= MIN_JAVA_VERSION &&
        fs.existsSync(path.join(root, 'lib', 'classes', 'UblHelper.class'));
    helper = new JavaHelper(root, () => 'java');
    ctx = {
        helper,
        bundledArtifactsPath: path.join(root, 'validation-artifacts'),
        artifactsOverridePath: '',
        rules: new RuleStore({
            storageDir: '',
            extensionPath: root,
            helper,
            bundledArtifactsPath: path.join(root, 'validation-artifacts'),
            getSettings: () => ({ source: 'bundled', disabled: [], autoUpdate: false, catalogUrl: '', allowedHosts: [], timeoutMs: 60000 }),
        }),
        customSchematron: [],
    };
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ubl-pipe-'));
});

after(() => {
    helper?.dispose();
    fs.rmSync(tmp, { recursive: true, force: true });
});

const skip = (t: any) => !javaOk && (t.skip('Java 11+ or compiled helper not available'), true);

test('the output is exactly what Saxon produces, even when tracing changes the result', async (t) => {
    if (skip(t)) {
        return;
    }
    // count(@*) on a literal element sees the trace attribute when instrumented
    const xsl = stylesheet('attrs.xsl', `<xsl:output indent="yes"/>
<xsl:template match="/">
  <xsl:variable name="v"><a x="1"/></xsl:variable>
  <out n="{count($v/a/@*)}"><xsl:if test="count($v/a/@*) = 1"><one/></xsl:if><s><xsl:value-of select="serialize($v)"/></s></out>
</xsl:template>`);
    const result = await transformAndValidate({ sourceXml: example('order.xml'), xsltStylesheet: xsl, enableTracing: true, traceAlways: true }, ctx);
    const cli = execFileSync('java', ['-cp', [path.join(root, 'lib', 'classes'), path.join(root, 'lib', 'Saxon-HE-12.10.jar'), path.join(root, 'lib', 'xmlresolver-5.3.3.jar')].join(path.delimiter),
        'UblHelper', 'transform', xsl, example('order.xml')], { encoding: 'utf8' });
    assert.equal(result.output, cli);
    assert.match(result.output, /<out n="1">/);
    assert.match(result.traceNote ?? '', /different output when instrumented/);
});

test('xsl:result-document files are written next to the input, without trace attributes', async (t) => {
    if (skip(t)) {
        return;
    }
    fs.copyFileSync(example('order.xml'), path.join(tmp, 'order.xml'));
    const xsl = stylesheet('rd.xsl', `<xsl:template match="/">
  <xsl:result-document href="parts/second.xml"><second><x/></second></xsl:result-document>
  <xsl:result-document href="latin1.xml" encoding="ISO-8859-1" indent="no"><t>Café</t></xsl:result-document>
  <main/>
</xsl:template>`);
    const result = await transformAndValidate({ sourceXml: path.join(tmp, 'order.xml'), xsltStylesheet: xsl, enableTracing: true, traceAlways: true }, ctx);
    const second = path.join(tmp, 'parts', 'second.xml');
    assert.deepEqual(result.writtenFiles, [second, path.join(tmp, 'latin1.xml')]);
    assert.doesNotMatch(fs.readFileSync(second, 'utf8'), /ublvtrace/);
    assert.match(fs.readFileSync(second, 'utf8'), /<second><x\/><\/second>/);
    // Written in the declared encoding
    assert.ok(fs.readFileSync(path.join(tmp, 'latin1.xml')).includes(Buffer.from('Café', 'latin1')));
});

test('stylesheet parameters, initial templates and modes are passed to Saxon', async (t) => {
    if (skip(t)) {
        return;
    }
    const params = stylesheet('params.xsl', `<xsl:param name="who" required="yes"/><xsl:param name="n" as="xs:integer" select="1"/>
<xsl:template match="/"><out who="{$who}" n="{$n + 1}"/></xsl:template>
<xsl:template match="/" mode="alt"><alt/></xsl:template>`);
    await assert.rejects(transformAndValidate({ sourceXml: example('order.xml'), xsltStylesheet: params }, ctx), /required parameter/i);
    const ok = await transformAndValidate({ sourceXml: example('order.xml'), xsltStylesheet: params, parameters: { who: 'Ann & Bob', n: '41' } }, ctx);
    assert.match(ok.output, /<out who="Ann &amp; Bob" n="42"\/>/);
    const alt = await transformAndValidate({ sourceXml: example('order.xml'), xsltStylesheet: params, parameters: { who: 'x' }, initialMode: 'alt' }, ctx);
    assert.match(alt.output, /<alt\/>/);
    const it = stylesheet('it.xsl', '<xsl:template name="xsl:initial-template"><started items="{count(//*)}"/></xsl:template>');
    const started = await transformAndValidate({ sourceXml: example('order.xml'), xsltStylesheet: it, initialTemplate: 'xsl:initial-template' }, ctx);
    assert.match(started.output, /<started items="[1-9]\d*"\/>/, 'the input is the global context item');
});

test('a DTD next to the input is read; files elsewhere are not', async (t) => {
    if (skip(t)) {
        return;
    }
    const dir = path.join(tmp, 'dtd');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'ext.dtd'), '<!ENTITY co "ACME Ltd"><!ATTLIST amount currency CDATA "EUR">');
    const secret = path.join(tmp, 'secret.txt');
    fs.writeFileSync(secret, 'TOP-SECRET');
    fs.writeFileSync(path.join(dir, 'in.xml'), `<?xml version="1.0"?>\n<!DOCTYPE order SYSTEM "ext.dtd" [<!ENTITY s SYSTEM "${pathToFileURL(secret)}">]>\n<order><co>&co;</co><amount>5</amount><x>&s;</x></order>`);
    const copy = stylesheet('copy.xsl', '<xsl:template match="/"><xsl:copy-of select="."/></xsl:template>');
    const result = await transformAndValidate({ sourceXml: path.join(dir, 'in.xml'), xsltStylesheet: copy }, ctx);
    assert.match(result.output, /<co>ACME Ltd<\/co>/);
    assert.match(result.output, /<amount currency="EUR">5<\/amount>/);
    assert.doesNotMatch(result.output, /TOP-SECRET/);
});

test('cancelling one request leaves the other requests running', async (t) => {
    if (skip(t)) {
        return;
    }
    const loop = stylesheet('loop.xsl', '<xsl:function name="f:spin" as="xs:integer" xmlns:f="urn:f"><xsl:param name="n" as="xs:integer"/><xsl:sequence select="f:spin($n + 1)"/></xsl:function>' +
        '<xsl:template match="/" xmlns:f="urn:f"><out><xsl:value-of select="f:spin(1)"/></out></xsl:template>');
    const fresh = new JavaHelper(root, () => 'java');
    try {
        const abortRunning = new AbortController();
        const abortWaiting = new AbortController();
        const running = fresh.transform(loop, example('order.xml'), false, { signal: abortRunning.signal });
        const waitingCancelled = fresh.transform(example('order-to-invoice.xsl'), example('order.xml'), false, { signal: abortWaiting.signal });
        const waiting = fresh.transform(example('order-to-invoice.xsl'), example('order.xml'));
        await new Promise(r => setTimeout(r, 1000));
        abortWaiting.abort();
        await assert.rejects(waitingCancelled, /Cancelled/);
        abortRunning.abort();
        await assert.rejects(running, /Cancelled/);
        assert.match((await waiting).output, /<Invoice/);
    } finally {
        fresh.dispose();
    }
});

test('a request\'s time limit starts when the helper gets to it, and a timeout spares the others', async (t) => {
    if (skip(t)) {
        return;
    }
    const fresh = new JavaHelper(root, () => 'java');
    try {
        const slow = stylesheet('slow.xsl', '<xsl:template match="/"><out><xsl:value-of select="sum(for $i in 1 to 40000000 return $i mod 7)"/></out></xsl:template>');
        await fresh.ping();
        const first = fresh.transform(slow, example('order.xml'), false, { timeoutMs: 60000 });
        // Waits behind the slow one longer than its own limit, but runs quickly once started
        const second = fresh.transform(example('order-to-invoice.xsl'), example('order.xml'), false, { timeoutMs: 500 });
        const loop = path.join(tmp, 'loop.xsl');
        const third = fresh.transform(loop, example('order.xml'), false, { timeoutMs: 1500 });
        const fourth = fresh.transform(example('order-to-invoice.xsl'), example('order.xml'));
        await first;
        assert.match((await second).output, /<Invoice/);
        await assert.rejects(third, /Timed out/);
        assert.match((await fourth).output, /<Invoice/);
    } finally {
        fresh.dispose();
    }
});

test('large outputs come back quickly', async (t) => {
    if (skip(t)) {
        return;
    }
    const big = stylesheet('big.xsl', '<xsl:template match="/"><Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"><xsl:for-each select="1 to 300000"><line n="{.}">some text for the line</line></xsl:for-each></Invoice></xsl:template>');
    const started = Date.now();
    const result = await transformAndValidate({ sourceXml: example('order.xml'), xsltStylesheet: big, enableTracing: true, validationScope: 'xsd-only' }, ctx);
    const ms = Date.now() - started;
    assert.ok(result.output.length > 10_000_000);
    assert.equal(result.traceEntries!.length, 300001);
    assert.ok(ms < 60000, `took ${ms}ms`);
});

test('the error shown for a failed transform is the error, not an earlier xsl:message', async (t) => {
    if (skip(t)) {
        return;
    }
    const xsl = stylesheet('msg.xsl', '<xsl:template match="/">\n<xsl:message>Processing order 42</xsl:message>\n<out><xsl:value-of select="1 div 0"/></out>\n</xsl:template>');
    try {
        await transformAndValidate({ sourceXml: example('order.xml'), xsltStylesheet: xsl, enableTracing: true }, ctx);
        assert.fail('expected an error');
    } catch (e) {
        assert.ok(e instanceof JavaToolError);
        const shown = describeToolError(e);
        assert.match(shown, /division by zero/i);
        assert.ok(shown.includes(xsl), shown);
    }
});

test('custom Schematron .sch files are compiled, cached and run, and can read files next to them', async (t) => {
    if (skip(t)) {
        return;
    }
    const { validateContent } = await import('../validation/validator');
    const { detectUblDocumentFromContent } = await import('../validation/documentDetector');
    const dir = path.join(tmp, 'my rules');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'codes.xml'), '<codes><code>ALLOWED</code></codes>');
    const sch = path.join(dir, 'house.sch');
    fs.writeFileSync(sch, `<schema xmlns="http://purl.oclc.org/dsdl/schematron" queryBinding="xslt2">
  <ns prefix="cbc" uri="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"/>
  <pattern><rule context="/*">
    <assert id="HOUSE-1" flag="fatal" test="cbc:Note = doc('codes.xml')//code">[HOUSE-1] The note must be an allowed code.</assert>
  </rule></pattern>
</schema>`);
    const invoice = fs.readFileSync(path.join(root, 'src', 'test', 'fixtures', 'invoice-with-attachments.xml'), 'utf8');
    const store = new RuleStore({
        storageDir: path.join(tmp, 'store'), extensionPath: root, helper,
        bundledArtifactsPath: path.join(root, 'validation-artifacts'),
        getSettings: () => ({ source: 'bundled', disabled: ['peppol-bis', 'en16931'], autoUpdate: false, catalogUrl: '', allowedHosts: [], timeoutMs: 60000 }),
    });
    const run = () => validateContent(invoice, detectUblDocumentFromContent(invoice)!, 'business-rules-only', { ...ctx, rules: store, customSchematron: [sch] });
    const first = await run();
    assert.deepEqual(first.toolErrors, []);
    assert.deepEqual(first.issues.map(i => i.ruleId), ['HOUSE-1']);
    assert.deepEqual(first.checks.map(c => [c.label, c.passed]), [['house', false]]);
    const compiled = fs.readdirSync(path.join(tmp, 'store', 'custom'));
    await run();
    assert.deepEqual(fs.readdirSync(path.join(tmp, 'store', 'custom')), compiled, 'cached');
    fs.writeFileSync(sch, fs.readFileSync(sch, 'utf8').replace('fatal', 'warning') + ' ');
    const changed = await run();
    assert.equal(changed.issues[0].severity, 1, 'recompiled after a change');
    assert.equal(fs.readdirSync(path.join(tmp, 'store', 'custom')).length, 1, 'old compilation removed');
});

test('SMP response signatures: verified, tampered, wrong network, forged CA name', async (t) => {
    if (skip(t)) {
        return;
    }
    const { judgeSmpSignature } = await import('../peppol/lookup');
    const fixture = path.join(root, 'src', 'test', 'fixtures', 'smp-servicemetadata.xml');
    const check = async (file: string, network: 'production' | 'test') =>
        judgeSmpSignature((await helper.verifySignature(file)).output, network, Date.parse('2026-12-10'));

    const ok = await check(fixture, 'production');
    assert.equal(ok.status, 'valid', ok.detail);
    assert.match(ok.detail, /PEPPOL SERVICE METADATA PUBLISHER CA - G3/);
    assert.equal((await check(fixture, 'test')).status, 'untrusted', 'production certificate on the test network');

    const tampered = path.join(tmp, 'tampered.xml');
    fs.writeFileSync(tampered, fs.readFileSync(fixture, 'utf8').replace('https://peppol.billit.be/as4', 'https://evil.example.com/as4'));
    const bad = await check(tampered, 'production');
    assert.deepEqual([bad.status, bad.detail], ['invalid', 'The signed content was changed (digest mismatch)']);

    // A self-made certificate that only copies the Peppol CA's name is not trusted
    let forged: string;
    try {
        const dir = fs.mkdtempSync(path.join(tmp, 'forge-'));
        execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '30', '-keyout', path.join(dir, 'k.pem'),
            '-out', path.join(dir, 'c.pem'), '-subj', '/C=BE/O=OpenPEPPOL AISBL/CN=PEPPOL SERVICE METADATA PUBLISHER CA - G3'], { stdio: 'ignore' });
        forged = fs.readFileSync(path.join(dir, 'c.pem'), 'utf8').replace(/-----[^-]+-----|\s/g, '');
    } catch {
        return t.skip('openssl not available');
    }
    const fake = judgeSmpSignature(`valid\ttrue\nissuer\tCN=PEPPOL SERVICE METADATA PUBLISHER CA - G3,O=OpenPEPPOL AISBL,C=BE\ncertificate\t${forged}\n`, 'production');
    assert.equal(fake.status, 'untrusted');
});
