import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { ScopedDiagnostics } from '../validation/scopedDiagnostics';

const uri = (name: string) => ({ toString: () => `file:///${name}` }) as unknown as vscode.Uri;

function fakeCollection() {
    const published = new Map<string, number>();
    return {
        published,
        set: (u: vscode.Uri, d: readonly vscode.Diagnostic[]) => published.set(u.toString(), d.length),
        delete: (u: vscode.Uri) => published.delete(u.toString()),
        dispose: () => undefined,
    } as unknown as vscode.DiagnosticCollection & { published: Map<string, number> };
}

function show(...docs: vscode.Uri[]): void {
    (vscode.window as unknown as { visibleTextEditors: unknown[] }).visibleTextEditors = docs.map(u => ({ document: { uri: u } }));
}

const problems = (n: number) => new Array(n).fill({}) as vscode.Diagnostic[];

test('lists only the problems of documents shown in an editor', () => {
    const inner = fakeCollection();
    const scoped = new ScopedDiagnostics(inner, () => true);
    const x = uri('x.xml'), y = uri('y.xml');

    show(x);
    scoped.set(x, problems(1));
    assert.deepEqual([...inner.published], [['file:///x.xml', 1]]);

    show(y); // switched tab: x hidden, y validated
    scoped.refresh();
    scoped.set(y, problems(2));
    assert.deepEqual([...inner.published], [['file:///y.xml', 2]]);

    show(x, y); // side by side: both
    scoped.refresh();
    assert.equal(inner.published.size, 2);

    scoped.set(x, problems(0)); // re-validated while visible: updated in place
    assert.equal(inner.published.get('file:///x.xml'), 0);

    show(y);
    scoped.refresh();
    scoped.set(x, problems(3)); // validated while hidden: stays hidden until shown
    assert.equal(inner.published.has('file:///x.xml'), false);
    show(x);
    scoped.refresh();
    assert.equal(inner.published.get('file:///x.xml'), 3);

    scoped.delete(x);
    assert.equal(inner.published.has('file:///x.xml'), false);
    show();
});

test('keeps every document listed when set to all files', () => {
    const inner = fakeCollection();
    const scoped = new ScopedDiagnostics(inner, () => false);
    show();
    scoped.set(uri('a.xml'), problems(1));
    scoped.set(uri('b.xml'), problems(1));
    assert.equal(inner.published.size, 2);
});
