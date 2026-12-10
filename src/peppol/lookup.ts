import * as crypto from 'crypto';
import { promises as dns } from 'dns';
import { decodeXmlEntities } from '../utils/xmlScan';
import { PEPPOL_CAS } from './caCertificates';

export type PeppolNetwork = 'production' | 'test';

/** Peppol SML DNS zones (operated by OpenPeppol since the move from the EC infrastructure) */
export const SML_ZONES: Record<PeppolNetwork, string> = {
    production: 'participant.sml.prod.tech.peppol.org',
    test: 'participant.sml.test.tech.peppol.org',
};

export const DIRECTORY_URLS: Record<PeppolNetwork, string> = {
    production: 'https://directory.peppol.eu',
    test: 'https://test-directory.peppol.eu',
};

const PARTICIPANT_SCHEME = 'iso6523-actorid-upis';
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 15_000;

function base32(buf: Buffer): string {
    const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
    let bits = 0;
    let value = 0;
    let out = '';
    for (const byte of buf) {
        value = (value << 8) | byte;
        bits += 8;
        while (bits >= 5) {
            out += alphabet[(value >>> (bits - 5)) & 31];
            bits -= 5;
        }
    }
    if (bits > 0) {
        out += alphabet[(value << (5 - bits)) & 31];
    }
    return out;
}

/**
 * DNS name of a participant in the SML (Peppol BDXL/U-NAPTR):
 * base32(sha256(lowercase(value))) without padding + "." + scheme + "." + zone
 */
export function smlHostname(participantId: string, network: PeppolNetwork): string {
    const hash = base32(crypto.createHash('sha256').update(participantId.toLowerCase(), 'utf8').digest());
    return `${hash}.${PARTICIPANT_SCHEME}.${SML_ZONES[network]}`;
}

/** Applies a U-NAPTR regexp like "!.*!https://smp.example.com!" (only the "match anything" form is used in Peppol). */
export function parseNaptrRegexp(regexp: string): string | undefined {
    if (regexp.length < 3) {
        return undefined;
    }
    const delim = regexp[0];
    const parts = regexp.split(delim);
    // ["", pattern, replacement, flags]
    if (parts.length < 3 || !/^https?:\/\//i.test(parts[2])) {
        return undefined;
    }
    return parts[2].replace(/\/+$/, '');
}

/** SMP base URL of a participant, or undefined when it isn't registered on that network. */
export async function lookupSmpUrl(participantId: string, network: PeppolNetwork): Promise<string | undefined> {
    let records: { service: string; regexp: string; flags: string }[];
    try {
        records = await dns.resolveNaptr(smlHostname(participantId, network));
    } catch (e: any) {
        if (e.code === 'ENOTFOUND' || e.code === 'ENODATA') {
            return undefined;
        }
        throw new Error(`DNS lookup failed (${e.code ?? e.message})`);
    }
    for (const r of records) {
        if (r.service.toLowerCase() === 'meta:smp') {
            const url = parseNaptrRegexp(r.regexp);
            if (url) {
                return url;
            }
        }
    }
    return undefined;
}

async function fetchText(url: string): Promise<string> {
    if (!/^https?:\/\//i.test(url)) {
        throw new Error(`Unsupported URL: ${url}`);
    }
    const res = await fetch(url, {
        headers: { Accept: 'application/xml, text/xml, application/json', 'User-Agent': 'ubl-validator-vscode' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.status === 404) {
        throw Object.assign(new Error('not found'), { status: 404 });
    }
    if (!res.ok) {
        throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
    }
    // Stop reading as soon as the limit is passed instead of downloading everything first
    const chunks: Buffer[] = [];
    let size = 0;
    const reader = res.body?.getReader();
    if (reader) {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) {
                break;
            }
            size += value.length;
            if (size > MAX_RESPONSE_BYTES) {
                await reader.cancel();
                throw new Error(`Response from ${new URL(url).host} is too large`);
            }
            chunks.push(Buffer.from(value));
        }
    }
    return Buffer.concat(chunks).toString('utf8');
}

function safeDecode(s: string): string {
    try {
        return decodeURIComponent(s);
    } catch {
        return s;
    }
}

const decodeXml = decodeXmlEntities;

/** Document type identifiers ("scheme::value") listed in an SMP ServiceGroup. */
export function parseServiceGroup(xml: string): string[] {
    const ids: string[] = [];
    const re = /<(?:[\w.-]+:)?ServiceMetadataReference\b[^>]*\bhref\s*=\s*["']([^"']+)["']/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(xml)) !== null) {
        const href = safeDecode(decodeXml(m[1]));
        const i = href.indexOf('/services/');
        if (i >= 0) {
            ids.push(href.slice(i + '/services/'.length));
        }
    }
    return ids;
}

export interface CertificateInfo {
    subject: string;
    issuer: string;
    validFrom: string;
    validTo: string;
    expired: boolean;
    /** The validity period hasn't started yet */
    notYetValid: boolean;
    /** Issued by a Peppol test CA */
    testCertificate: boolean;
}

export interface EndpointInfo {
    transportProfile: string;
    url?: string;
    activation?: string;
    expiration?: string;
    certificate?: CertificateInfo;
}

export interface ProcessInfo {
    processId: string;
    endpoints: EndpointInfo[];
}

function localText(xml: string, name: string): string | undefined {
    const m = xml.match(new RegExp(`<(?:[\\w.-]+:)?${name}\\b[^>]*>([^<]*)<`));
    return m ? decodeXml(m[1]).trim() : undefined;
}

export function describeCertificate(base64: string): CertificateInfo | undefined {
    try {
        const cert = new crypto.X509Certificate(Buffer.from(base64.replace(/\s+/g, ''), 'base64'));
        const cn = (dn: string) => dn.match(/CN=([^\n,]+)/)?.[1]?.trim() ?? dn.replace(/\n/g, ', ');
        const issuer = cn(cert.issuer);
        return {
            subject: cn(cert.subject),
            issuer,
            validFrom: new Date(cert.validFrom).toISOString().slice(0, 10),
            validTo: new Date(cert.validTo).toISOString().slice(0, 10),
            expired: Date.parse(cert.validTo) < Date.now(),
            notYetValid: Date.parse(cert.validFrom) > Date.now(),
            testCertificate: /test/i.test(issuer),
        };
    } catch {
        return undefined;
    }
}

/** Processes and endpoints from an SMP SignedServiceMetadata (Peppol SMP or OASIS BDXR SMP 1). */
export function parseServiceMetadata(xml: string): { processes: ProcessInfo[]; redirect?: string } {
    const redirect = xml.match(/<(?:[\w.-]+:)?Redirect\b[^>]*\bhref\s*=\s*["']([^"']+)["']/)?.[1];
    const processes: ProcessInfo[] = [];
    const processRe = /<(?:[\w.-]+:)?Process\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?Process>/g;
    let p: RegExpExecArray | null;
    while ((p = processRe.exec(xml)) !== null) {
        const body = p[1];
        const pid = body.match(/<(?:[\w.-]+:)?ProcessIdentifier\b([^>]*)>([^<]*)</);
        const scheme = pid?.[1].match(/scheme\s*=\s*["']([^"']*)["']/)?.[1];
        const endpoints: EndpointInfo[] = [];
        const endpointRe = /<(?:[\w.-]+:)?Endpoint\b([^>]*)>([\s\S]*?)<\/(?:[\w.-]+:)?Endpoint>/g;
        let e: RegExpExecArray | null;
        while ((e = endpointRe.exec(body)) !== null) {
            const cert = localText(e[2], 'Certificate');
            endpoints.push({
                transportProfile: e[1].match(/transportProfile\s*=\s*["']([^"']*)["']/)?.[1] ?? '',
                url: localText(e[2], 'EndpointURI') ?? localText(e[2], 'Address'),
                activation: localText(e[2], 'ServiceActivationDate'),
                expiration: localText(e[2], 'ServiceExpirationDate'),
                certificate: cert ? describeCertificate(cert) : undefined,
            });
        }
        if (pid) {
            processes.push({ processId: `${scheme ? scheme + '::' : ''}${decodeXml(pid[2]).trim()}`, endpoints });
        }
    }
    return { processes, redirect: redirect ? decodeXml(redirect) : undefined };
}

/** "<root ns>::<local name>##<customization>::<version>" split into its parts. */
function splitDocumentType(value: string): { root: string; customization: string; version: string } | undefined {
    const m = value.match(/^(.*)##(.*)::([^:]*)$/);
    return m ? { root: m[1], customization: m[2], version: m[3] } : undefined;
}

/**
 * True if an SMP document type matches the document's: the same value, or a
 * peppol-doctype-wildcard entry (Peppol PINT) whose customization ID ends in
 * "*" — e.g. "...Invoice##urn:peppol:pint:billing-1@jp-1*::2.1" accepts every
 * document whose customization ID starts with "urn:peppol:pint:billing-1@jp-1"
 * and whose root element and syntax version are the same.
 */
export function documentTypeMatches(registered: string, wanted: string): boolean {
    const sep = registered.indexOf('::');
    const scheme = registered.slice(0, sep);
    const value = registered.slice(sep + 2);
    const wantedValue = wanted.slice(wanted.indexOf('::') + 2);
    if (value === wantedValue) {
        return true;
    }
    if (scheme !== 'peppol-doctype-wildcard') {
        return false;
    }
    const r = splitDocumentType(value);
    const w = splitDocumentType(wantedValue);
    if (!r || !w) {
        return value.endsWith('*') && wantedValue.startsWith(value.slice(0, -1));
    }
    if (r.root !== w.root || r.version !== w.version) {
        return false;
    }
    return r.customization.endsWith('*')
        ? w.customization.startsWith(r.customization.slice(0, -1))
        : w.customization === r.customization;
}

export interface DirectoryEntry {
    name?: string;
    country?: string;
}

export async function lookupDirectory(participantId: string, network: PeppolNetwork): Promise<DirectoryEntry | undefined> {
    const url = `${DIRECTORY_URLS[network]}/search/1.0/json?participant=${encodeURIComponent(`${PARTICIPANT_SCHEME}::${participantId}`)}`;
    const data = JSON.parse(await fetchText(url));
    const entity = data?.matches?.[0]?.entities?.[0];
    if (!entity) {
        return undefined;
    }
    return { name: entity.name?.[0]?.name, country: entity.countryCode };
}

/** Result of checking an SMP response's signature (Peppol SMP spec: responses must be signed). */
export interface SignatureCheck {
    /**
     * valid: signed, unchanged, by a certificate from the Peppol SMP CA of this network;
     * invalid: the signature doesn't match the content; untrusted: valid signature, wrong or unknown CA;
     * unchecked: could not be checked (e.g. no Java)
     */
    status: 'valid' | 'invalid' | 'untrusted' | 'unchecked';
    detail: string;
    signer?: string;
}

/** Checks an XML signature: raw output of UblHelper verifysig (key\tvalue lines). */
export type SignatureVerifier = (xml: string) => Promise<string>;

/**
 * Judges an SMP signature: Java says whether the signature matches the
 * content; here the signing certificate must chain to the bundled Peppol
 * SMP CA (generation 3) of the network and be within its validity period.
 */
export function judgeSmpSignature(verifierOutput: string, network: PeppolNetwork, now = Date.now()): SignatureCheck {
    const v = new Map(verifierOutput.split('\n').filter(Boolean).map(l => {
        const i = l.indexOf('\t');
        return [l.slice(0, i), l.slice(i + 1)] as [string, string];
    }));
    const signer = v.get('subject')?.match(/CN=([^,]+)/)?.[1];
    if (v.get('valid') !== 'true') {
        return { status: 'invalid', detail: v.get('reason') ?? 'The signature is not valid', signer };
    }
    let leaf: crypto.X509Certificate;
    try {
        leaf = new crypto.X509Certificate(Buffer.from(v.get('certificate') ?? '', 'base64'));
    } catch {
        return { status: 'untrusted', detail: 'The signing certificate could not be read', signer };
    }
    if (Date.parse(leaf.validTo) < now || Date.parse(leaf.validFrom) > now) {
        return { status: 'untrusted', detail: `The SMP certificate is not valid now (valid ${leaf.validFrom} to ${leaf.validTo})`, signer };
    }
    for (const net of [network, network === 'production' ? 'test' : 'production'] as PeppolNetwork[]) {
        const smpCa = peppolCa(net, 'smp');
        const root = peppolCa(net, 'root');
        if (leaf.checkIssued(smpCa) && leaf.verify(smpCa.publicKey) && smpCa.verify(root.publicKey)) {
            return net === network
                ? { status: 'valid', detail: `Signed by ${signer ?? 'the SMP'} (${smpCa.subject.match(/CN=([^\n]+)/)?.[1]})`, signer }
                : { status: 'untrusted', detail: `Signed with a ${net} certificate on the ${network} network`, signer };
        }
    }
    const issuer = v.get('issuer')?.match(/CN=([^,]+)/)?.[1] ?? 'an unknown CA';
    return {
        status: 'untrusted',
        detail: /SERVICE METADATA PUBLISHER/i.test(issuer)
            ? `Signed by ${issuer}, an older Peppol CA generation this version doesn't verify`
            : `Signed by ${issuer}, not the Peppol SMP CA`,
        signer,
    };
}

const caCache = new Map<string, crypto.X509Certificate>();
function peppolCa(network: PeppolNetwork, kind: 'root' | 'smp'): crypto.X509Certificate {
    const key = `${network}|${kind}`;
    let cert = caCache.get(key);
    if (!cert) {
        const entry = PEPPOL_CAS.find(c => c.network === network && c.kind === kind)!;
        cert = new crypto.X509Certificate(entry.pem);
        // Guards against a damaged or swapped bundled certificate
        if (cert.fingerprint256 !== entry.fingerprint256) {
            throw new Error(`Bundled Peppol ${network} ${kind} CA does not match its published fingerprint`);
        }
        caCache.set(key, cert);
    }
    return cert;
}

export interface ParticipantLookup {
    network: PeppolNetwork;
    participantId: string;
    registered: boolean;
    smpUrl?: string;
    documentTypes: string[];
    /** Whether the participant accepts the document's type (undefined when unknown) */
    acceptsDocument?: boolean;
    matchedDocumentType?: string;
    /** Whether the matched document type lists the document's process */
    acceptsProcess?: boolean;
    /** Signature of the service metadata (when it was fetched and a verifier was given) */
    signature?: SignatureCheck;
    processes?: ProcessInfo[];
    directory?: DirectoryEntry;
    error?: string;
    /** When the lookup ran (ms since epoch) */
    checkedAt: number;
}

/**
 * Looks a participant up on one network: SML registration, SMP service group,
 * the service metadata for the document type (when given) and the Directory.
 */
export async function lookupParticipant(
    participantId: string,
    network: PeppolNetwork,
    documentTypeId?: string,
    processId?: string,
    verify?: SignatureVerifier
): Promise<ParticipantLookup> {
    const result: ParticipantLookup = { network, participantId, registered: false, documentTypes: [], checkedAt: Date.now() };
    try {
        result.smpUrl = await lookupSmpUrl(participantId, network);
    } catch (e: any) {
        result.error = e.message;
        return result;
    }
    if (!result.smpUrl) {
        return result;
    }
    result.registered = true;

    const encodedParticipant = encodeURIComponent(`${PARTICIPANT_SCHEME}::${participantId}`);
    const [group, directory] = await Promise.allSettled([
        fetchText(`${result.smpUrl}/${encodedParticipant}`),
        lookupDirectory(participantId, network),
    ]);
    if (directory.status === 'fulfilled') {
        result.directory = directory.value;
    }
    if (group.status === 'rejected') {
        result.error = `SMP ${new URL(result.smpUrl).host}: ${(group.reason as Error).message}`;
        return result;
    }
    result.documentTypes = parseServiceGroup(group.value);

    if (documentTypeId) {
        result.matchedDocumentType = result.documentTypes.find(d => documentTypeMatches(d, documentTypeId));
        result.acceptsDocument = !!result.matchedDocumentType;
        if (result.matchedDocumentType) {
            try {
                let url = `${result.smpUrl}/${encodedParticipant}/services/${encodeURIComponent(result.matchedDocumentType)}`;
                let xml = await fetchText(url);
                let meta = parseServiceMetadata(xml);
                if (meta.redirect && meta.processes.length === 0) {
                    url = meta.redirect;
                    xml = await fetchText(url);
                    meta = parseServiceMetadata(xml);
                }
                result.processes = meta.processes;
                if (verify) {
                    try {
                        result.signature = judgeSmpSignature(await verify(xml), network);
                    } catch (e: any) {
                        result.signature = { status: 'unchecked', detail: `Signature not checked: ${e.summary ?? e.message}` };
                    }
                }
                if (processId) {
                    result.acceptsProcess = meta.processes.some(p => p.processId === processId);
                }
            } catch (e: any) {
                result.error = `Service details: ${e.message}`;
            }
        }
    }
    return result;
}

const cache = new Map<string, { at: number; value: Promise<ParticipantLookup> }>();
const CACHE_MS = 10 * 60 * 1000;

/** lookupParticipant with a 10-minute cache; `force` bypasses it. */
export function lookupParticipantCached(
    participantId: string,
    network: PeppolNetwork,
    documentTypeId?: string,
    processId?: string,
    force = false,
    verify?: SignatureVerifier
): Promise<ParticipantLookup> {
    const key = [network, participantId.toLowerCase(), documentTypeId ?? '', processId ?? ''].join('|');
    const hit = cache.get(key);
    if (!force && hit && Date.now() - hit.at < CACHE_MS) {
        return hit.value;
    }
    const value = lookupParticipant(participantId, network, documentTypeId, processId, verify);
    cache.set(key, { at: Date.now(), value });
    // Failures (network down, SMP error) are retried next time instead of being remembered
    value.then(r => {
        if (r.error && cache.get(key)?.value === value) {
            cache.delete(key);
        }
    }, () => cache.delete(key));
    return value;
}

/** A cached, still fresh lookup result, without contacting the network. */
export function peekParticipantCache(
    participantId: string,
    network: PeppolNetwork,
    documentTypeId?: string,
    processId?: string
): Promise<ParticipantLookup> | undefined {
    const hit = cache.get([network, participantId.toLowerCase(), documentTypeId ?? '', processId ?? ''].join('|'));
    return hit && Date.now() - hit.at < CACHE_MS ? hit.value : undefined;
}
