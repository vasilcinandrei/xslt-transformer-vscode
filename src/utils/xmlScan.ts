/** An element found by scanXml, in document order. */
export interface XmlElement {
    /** Qualified name as written, e.g. "cbc:ID" */
    name: string;
    /** 1-based line and column of the '<' */
    startLine: number;
    startColumn: number;
    /** 1-based line of the '>' that ends the start tag, and the column just past it */
    endLine: number;
    endColumn: number;
    /** Index of the parent element, -1 for the root */
    parent: number;
}

/**
 * Scans XML once, in linear time, and lists its elements with their
 * positions and parents. It is not a validating parser; comments, CDATA,
 * processing instructions and DOCTYPE declarations are skipped.
 *
 * With `strip`, matches of that (global) pattern are removed from start tags
 * (never from text, comments or CDATA), and the capture groups of the last
 * match with a first group are recorded on the element as `captured`.
 */
export function scanXml(raw: string, strip?: RegExp): {
    text: string;
    elements: (XmlElement & { captured?: string[] })[];
} {
    const parts: string[] = [];
    const elements: (XmlElement & { captured?: string[] })[] = [];
    const stack: number[] = [];
    let line = 1;
    // Length of the text emitted so far, and where its last line starts
    let emitted = 0;
    let lineStart = 0;

    const emit = (piece: string) => {
        parts.push(piece);
        let k = piece.indexOf('\n');
        while (k >= 0) {
            line++;
            lineStart = emitted + k + 1;
            k = piece.indexOf('\n', k + 1);
        }
        emitted += piece.length;
    };
    const past = (marker: string, from: number) => {
        const idx = raw.indexOf(marker, from);
        return idx < 0 ? raw.length : idx + marker.length;
    };

    let i = 0;
    while (i < raw.length) {
        const lt = raw.indexOf('<', i);
        if (lt < 0) {
            emit(raw.slice(i));
            break;
        }
        if (lt > i) {
            emit(raw.slice(i, lt));
        }
        let end: number;
        const next = raw.charCodeAt(lt + 1);
        if (raw.startsWith('<!--', lt)) {
            end = past('-->', lt + 4);
        } else if (raw.startsWith('<![CDATA[', lt)) {
            end = past(']]>', lt + 9);
        } else if (next === 63 /* ? */) {
            end = past('?>', lt + 2);
        } else if (next === 33 /* ! */) {
            end = doctypeEnd(raw, lt);
        } else if (next === 47 /* / */) {
            end = past('>', lt + 2);
            stack.pop();
        } else {
            end = findTagEnd(raw, lt);
            let tag = raw.slice(lt, end);
            let captured: string[] | undefined;
            if (strip) {
                tag = tag.replace(strip, (...m: any[]) => {
                    if (m[1] !== undefined) {
                        captured = m.slice(1, -2).filter((g: unknown) => typeof g === 'string');
                    }
                    return '';
                });
            }
            const startLine = line;
            const startColumn = emitted - lineStart + 1;
            emit(tag);
            const name = tag.slice(1).match(/^[^\s/>]+/)?.[0] ?? '';
            const element: XmlElement & { captured?: string[] } = {
                name,
                startLine,
                startColumn,
                endLine: line,
                endColumn: emitted - lineStart + 1,
                parent: stack.length ? stack[stack.length - 1] : -1,
            };
            if (captured) {
                element.captured = captured;
            }
            elements.push(element);
            if (!tag.endsWith('/>')) {
                stack.push(elements.length - 1);
            }
            i = end;
            continue;
        }
        emit(raw.slice(lt, end));
        i = end;
    }
    return { text: parts.join(''), elements };
}

/** The local part of a qualified name. */
export function localName(name: string): string {
    const i = name.indexOf(':');
    return i >= 0 ? name.slice(i + 1) : name;
}

/** End of a <!DOCTYPE ...> declaration, including an internal subset. */
function doctypeEnd(s: string, start: number): number {
    let depth = 0;
    let quote = '';
    for (let i = start + 2; i < s.length; i++) {
        const c = s[i];
        if (quote) {
            if (c === quote) {
                quote = '';
            }
        } else if (c === '"' || c === "'") {
            quote = c;
        } else if (c === '[') {
            depth++;
        } else if (c === ']') {
            depth--;
        } else if (c === '>' && depth <= 0) {
            return i + 1;
        }
    }
    return s.length;
}

/** Offset just past the '>' that ends the start tag at `start`, respecting quoted values. */
export function findTagEnd(s: string, start: number): number {
    let quote = '';
    for (let i = start + 1; i < s.length; i++) {
        const c = s[i];
        if (quote) {
            if (c === quote) {
                quote = '';
            }
        } else if (c === '"' || c === "'") {
            quote = c;
        } else if (c === '>') {
            return i + 1;
        }
    }
    return s.length;
}

export function escapeRegex(s: string): string {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Decodes the predefined XML entities and character references. */
export function decodeXmlEntities(s: string): string {
    return s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (whole, ref: string) => {
        switch (ref) {
            case 'amp': return '&';
            case 'lt': return '<';
            case 'gt': return '>';
            case 'quot': return '"';
            case 'apos': return "'";
        }
        const code = ref[1] === 'x' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
        try {
            return String.fromCodePoint(code);
        } catch {
            return whole;
        }
    });
}
