import * as fs from 'fs';

/** Rewrites the encoding in the XML declaration to UTF-8. */
export function declareUtf8(content: string): string {
    return content.replace(/^(\uFEFF?\s*<\?xml[^>]*?\bencoding\s*=\s*)(["'])[^"']*\2/, '$1$2UTF-8$2');
}

/**
 * Decodes XML bytes the way an XML parser would: byte order mark first,
 * then the encoding in the XML declaration, else UTF-8.
 */
export function decodeXml(buf: Buffer): string {
    if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
        return buf.toString('utf8', 3);
    }
    if (buf[0] === 0xff && buf[1] === 0xfe) {
        return new TextDecoder('utf-16le').decode(buf.subarray(2));
    }
    if (buf[0] === 0xfe && buf[1] === 0xff) {
        return new TextDecoder('utf-16be').decode(buf.subarray(2));
    }
    // UTF-16 without a byte order mark: "<?" as two-byte characters
    if (buf[0] === 0x3c && buf[1] === 0x00) {
        return new TextDecoder('utf-16le').decode(buf);
    }
    if (buf[0] === 0x00 && buf[1] === 0x3c) {
        return new TextDecoder('utf-16be').decode(buf);
    }
    const head = buf.subarray(0, 200).toString('latin1');
    const label = head.match(/^\s*<\?xml[^>]*?\bencoding\s*=\s*["']([A-Za-z0-9._:-]+)["']/)?.[1];
    if (!label || /^utf-?8$/i.test(label)) {
        return buf.toString('utf8');
    }
    try {
        return new TextDecoder(label).decode(buf);
    } catch {
        return buf.toString('utf8');
    }
}

/** Reads an XML file as text, honouring its declared encoding. */
export function readXmlFile(filePath: string): string {
    return decodeXml(fs.readFileSync(filePath));
}
