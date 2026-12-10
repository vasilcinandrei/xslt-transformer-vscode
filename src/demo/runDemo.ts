import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFile, execFileSync } from 'child_process';
import { promisify } from 'util';
import { runTests } from '@vscode/test-electron';

/*
 * Records the README GIFs (macOS): starts a clean VS Code with a demo
 * workspace, lets ./scenes drive it, captures its window a few times a second
 * and builds one GIF per scene into media/screenshots/, drawing the pointer,
 * clicks and key presses the scenes logged (overlay.swift).
 *
 *   npm run demo:gifs                 all scenes
 *   DEMO_SCENES=auto-transform npm run demo:gifs   some scenes
 *
 * Needs ffmpeg and Xcode's swiftc, and Screen Recording permission for the terminal.
 */

const run = promisify(execFile);
const root = path.resolve(__dirname, '..', '..');
const WINDOW_TITLE = 'ubl-demo';
/** Window title bar height in points; cropped off */
const TITLE_BAR = 28;

export function prepareWorkspace(dir: string): void {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    const demo = fs.readFileSync(path.join(root, 'src', 'demo', 'invoice.xml'), 'utf8');
    // Validate: an invoice without its issue date
    fs.writeFileSync(path.join(dir, 'invoice.xml'), demo.replace(/\s*<cbc:IssueDate>[^<]*<\/cbc:IssueDate>/, ''));
    // Preview: the same invoice with a PDF attachment (taken from the test fixture)
    const fixture = fs.readFileSync(path.join(root, 'src', 'test', 'fixtures', 'invoice-with-attachments.xml'), 'utf8');
    const pdfRef = fixture.match(/<cac:AdditionalDocumentReference>[\s\S]*?application\/pdf[\s\S]*?<\/cac:AdditionalDocumentReference>/)![0];
    fs.writeFileSync(path.join(dir, 'invoice-with-pdf.xml'), demo.replace('  <cac:AccountingSupplierParty>', `  ${pdfRef}\n  <cac:AccountingSupplierParty>`));
    // Peppol: a receiver registered on the production network
    fs.writeFileSync(path.join(dir, 'peppol-invoice.xml'), demo
        .replace('<cbc:EndpointID schemeID="0208">0403170701</cbc:EndpointID>', '<cbc:EndpointID schemeID="0192">974760673</cbc:EndpointID>')
        .replace(/Contoso Logistics NV/g, 'Brønnøysundregistrene').replace('Havenlaan 12', 'Havnegata 48').replace('Antwerpen', 'Brønnøysund')
        .replace('<cbc:PostalZone>2000</cbc:PostalZone>', '<cbc:PostalZone>8900</cbc:PostalZone>')
        .replace('<cbc:IdentificationCode>BE</cbc:IdentificationCode>', '<cbc:IdentificationCode>NO</cbc:IdentificationCode>'));
    // Transform: the example mapping with cbc:DueDate and cbc:InvoiceTypeCode in the wrong order
    const ex = path.join(root, 'examples', 'ubl');
    fs.copyFileSync(path.join(ex, 'order.xml'), path.join(dir, 'order.xml'));
    fs.copyFileSync(path.join(ex, 'common.xsl'), path.join(dir, 'common.xsl'));
    const lines = fs.readFileSync(path.join(ex, 'order-to-invoice.xsl'), 'utf8').split('\n');
    const due = lines.findIndex(l => l.includes('<cbc:DueDate>'));
    const type = lines.findIndex(l => l.includes('<cbc:InvoiceTypeCode>'));
    [lines[due], lines[type]] = [lines[type], lines[due]];
    fs.writeFileSync(path.join(dir, 'order-to-invoice.xsl'), lines.join('\n'));
}

function prepareUserData(dir: string): void {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(path.join(dir, 'User'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'User', 'settings.json'), JSON.stringify({
        'workbench.colorTheme': 'Default Dark Modern',
        'workbench.startupEditor': 'none',
        'workbench.welcomePage.walkthroughs.openOnInstall': false,
        'workbench.tips.enabled': false,
        'workbench.enableExperiments': false,
        'workbench.editor.enablePreview': false,
        'workbench.hover.delay': 200,
        'editor.hover.delay': 200,
        'workbench.layoutControl.enabled': false,
        'workbench.secondarySideBar.defaultVisibility': 'hidden',
        'window.commandCenter': false,
        'window.newWindowDimensions': 'default',
        'chat.disableAIFeatures': true,
        'chat.commandCenter.enabled': false,
        'security.workspace.trust.enabled': false,
        'update.mode': 'none',
        'telemetry.telemetryLevel': 'off',
        'extensions.ignoreRecommendations': true,
        'git.enabled': false,
        'editor.minimap.enabled': false,
        'editor.fontSize': 14,
        'window.zoomLevel': 1,
        'editor.lightbulb.enabled': 'off',
        'editor.stickyScroll.enabled': false,
        'breadcrumbs.enabled': false,
        'files.autoSave': 'off',
    }, null, 2));
}

async function findWindow(helper: string, deadline: number): Promise<number> {
    while (Date.now() < deadline) {
        const { stdout } = await run(helper, [WINDOW_TITLE]).catch(() => ({ stdout: '' }));
        const id = parseInt(stdout.trim().split(' ')[0], 10);
        if (id) {
            return id;
        }
        await new Promise(r => setTimeout(r, 300));
    }
    throw new Error(`No window titled "${WINDOW_TITLE}" appeared`);
}

/** Captures the window into `dir` until `done` resolves; returns [file, time] pairs. */
async function record(helper: string, dir: string, done: Promise<unknown>): Promise<[string, number][]> {
    let finished = false;
    done.finally(() => {
        finished = true;
    });
    const id = await findWindow(helper, Date.now() + 120_000);
    const frames: [string, number][] = [];
    while (!finished) {
        const t = Date.now();
        const f = path.join(dir, `${t}.jpg`);
        await run('screencapture', ['-x', '-o', `-l${id}`, '-t', 'jpg', f]).catch(() => undefined);
        if (fs.existsSync(f)) {
            frames.push([f, t]);
        }
        const wait = 120 - (Date.now() - t);
        if (wait > 0) {
            await new Promise(r => setTimeout(r, wait));
        }
    }
    return frames;
}

interface DemoEvent {
    t: number;
    scene?: string;
    event?: 'start' | 'end';
    pointer?: 'move' | 'click';
    x?: number;
    y?: number;
    ms?: number;
    key?: string;
}

const FPS = 15;
const CLICK_MS = 450;
const KEY_MS = 1400;
/** A capture shows the window about this long after its timestamp */
const CAPTURE_LAG = 60;

const ease = (k: number) => (k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2);

/** Pointer position, click ripple and key caption at time t. */
function pointerAt(events: DemoEvent[], t: number): { x: number; y: number; click: number; caption: string } {
    let x = 720, y = 450, fromX = 720, fromY = 450;
    let click = -1, caption = '';
    for (const e of events) {
        if (e.t > t) {
            break;
        }
        if (e.pointer === 'move') {
            fromX = x; fromY = y;
            const k = e.ms ? Math.min(1, (t - e.t) / e.ms) : 1;
            x = fromX + (e.x! - fromX) * ease(k);
            y = fromY + (e.y! - fromY) * ease(k);
            if (k < 1) {
                // Still moving: later events can't have started yet
                continue;
            }
            x = e.x!; y = e.y!;
        } else if (e.pointer === 'click' && t - e.t < CLICK_MS) {
            click = (t - e.t) / CLICK_MS;
        } else if (e.key && t - e.t < KEY_MS) {
            caption = e.key;
        }
    }
    return { x, y, click, caption };
}

async function makeGif(
    name: string, frames: [string, number][], events: DemoEvent[], from: number, to: number, work: string, overlay: string
): Promise<string> {
    const out = path.join(work, `out-${name}`);
    fs.mkdirSync(out, { recursive: true });
    const jobs: string[] = [];
    let i = 0;
    for (let t = from; t <= to; t += 1000 / FPS) {
        // Latest capture that already shows the screen at time t
        const shot = frames.filter(([, ft]) => ft + CAPTURE_LAG <= t).pop() ?? frames.find(([, ft]) => ft >= from);
        if (!shot) {
            continue;
        }
        const p = pointerAt(events, t);
        jobs.push([shot[0], path.join(out, `${String(i++).padStart(5, '0')}.png`), p.x.toFixed(1), p.y.toFixed(1), p.click.toFixed(3), p.caption].join('\t'));
    }
    const jobFile = path.join(work, `${name}.tsv`);
    fs.writeFileSync(jobFile, jobs.join('\n') + '\n');
    await run(overlay, ['compose', jobFile, String(TITLE_BAR)], { maxBuffer: 1 << 26 });
    const gif = path.join(root, 'media', 'screenshots', `${name}.gif`);
    await run('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(FPS), '-i', path.join(out, '%05d.png'),
        '-vf', 'split[a][b];[a]palettegen=max_colors=256:stats_mode=full[p];[b][p]paletteuse=dither=none:diff_mode=rectangle',
        '-loop', '0', gif], { maxBuffer: 1 << 26 });
    return gif;
}

async function main(): Promise<void> {
    if (process.platform !== 'darwin') {
        throw new Error('The demo recorder uses macOS screencapture');
    }
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'ubl-demo-rec-'));
    const workspace = path.join(work, WINDOW_TITLE);
    const userData = path.join(work, 'user-data');
    const frameDir = path.join(work, 'frames');
    const markers = path.join(work, 'markers.jsonl');
    fs.mkdirSync(frameDir);
    prepareWorkspace(workspace);
    prepareUserData(userData);
    const helper = path.join(work, 'window');
    execFileSync('swiftc', ['-O', '-o', helper, path.join(root, 'src', 'demo', 'window.swift')]);
    const overlay = path.join(work, 'overlay');
    execFileSync('swiftc', ['-O', '-o', overlay, path.join(root, 'src', 'demo', 'overlay.swift')]);

    const vscodeRun = runTests({
        extensionDevelopmentPath: root,
        extensionTestsPath: path.join(__dirname, 'scenes'),
        launchArgs: [workspace, '--disable-extensions', `--user-data-dir=${userData}`],
        extensionTestsEnv: { DEMO_MARKERS: markers, DEMO_SCENES: process.env.DEMO_SCENES ?? '' },
    });
    const frames = await record(helper, frameDir, vscodeRun.catch(() => undefined));
    await vscodeRun;

    const events = fs.readFileSync(markers, 'utf8').trim().split('\n').map(l => JSON.parse(l) as DemoEvent);
    for (const start of events.filter(e => e.event === 'start' && !e.scene!.startsWith('cal-'))) {
        const end = events.find(e => e.scene === start.scene && e.event === 'end');
        if (end) {
            const gif = await makeGif(start.scene!, frames, events, start.t, end.t, work, overlay);
            console.log(`${path.relative(root, gif)}  ${(fs.statSync(gif).size / 1e6).toFixed(1)} MB`);
        }
    }
    if (process.env.DEMO_KEEP) {
        console.log(`Frames kept in ${frameDir}`);
    } else {
        fs.rmSync(work, { recursive: true, force: true });
    }
}

if (require.main === module) {
    main().catch(err => {
        console.error(err);
        process.exit(1);
    });
}
