import { envOf, FakeSource, freeze } from './helpers.ts';
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { inflateSync } from 'node:zlib';
import { errorPng, Renderer, toGrayPng } from '../src/render.ts';
import { newDashboard, Store, type Dashboard, type Tile } from '../src/store.ts';
import { WIDGETS } from '../src/widgets/index.ts';
import { PRESETS } from '../src/theme.ts';
import { HOUR } from '../src/source.ts';

const tile = (id: string, type: string, config = {}, y = 0): Tile => ({ id, type, pos: { x: 0, y, w: 12, h: 4 }, config });
const dash = (...widgets: Tile[]): Dashboard => ({ ...newDashboard('d'), widgets });

/** Size and grey values of a PNG as our encoder writes it (no filters, one IDAT). */
export function decode(png: Buffer) {
    assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    const [w, h] = [png.readUInt32BE(16), png.readUInt32BE(20)];
    assert.deepEqual([...png.subarray(24, 29)], [8, 0, 0, 0, 0], '8-bit greyscale');
    const at = png.indexOf('IDAT');
    const rows = inflateSync(png.subarray(at + 4, at + 4 + png.readUInt32BE(at - 4)));
    assert.equal(rows.length, (w + 1) * h);
    return { w, h, pixels: rows.filter((_, i) => i % (w + 1) !== 0) };
}
const dark = (pixels: Uint8Array) => pixels.reduce((n, v) => n + (v < 128 ? 1 : 0), 0);

const src = new FakeSource();
let renderer: Renderer;
beforeEach(() => {
    const now = freeze('2026-12-20T15:30:00+01:00');
    src.readings = { t: [[now - 20 * HOUR, 3], [now - 5 * HOUR, 9], [now, 5]] };
    src.states = { a: 1 };
    src.calls = [];
    renderer = new Renderer(envOf(src));
});

test('a dashboard is a PNG of the Kindle size in 16 greys, for every theme', async () => {
    const d = dash(tile('a', 'clock'), tile('b', 'graph', { measurement: 't' }, 4), tile('c', 'iobroker', { state_id: 'a' }, 8));
    for (const preset of Object.keys(PRESETS)) {
        const { w, h, pixels } = decode(await renderer.png({ ...d, theme: { preset } }));
        assert.deepEqual([w, h], [758, 1024]);
        assert.ok([...new Set(pixels)].every(v => v % 17 === 0));
        assert.ok(dark(pixels) > 2000, 'something is drawn');
    }
    assert.deepEqual([...new Set(decode(await renderer.png({ ...d, dither: 'fs' })).pixels)].sort(), [0, 255]);
});

test('dithering keeps the brightness; transparent is white', () => {
    const rgba = new Uint8Array(100 * 100 * 4).fill(100).map((v, i) => (i % 4 === 3 ? 255 : v));
    for (const mode of ['gray16', 'fs', 'none'] as const) {
        const { pixels } = decode(toGrayPng(rgba, 100, 100, mode));
        assert.ok(Math.abs(pixels.reduce((a, b) => a + b, 0) / 1e4 - 100) < 3, mode);
    }
    assert.ok(decode(toGrayPng(new Uint8Array(40), 5, 2, 'gray16')).pixels.every(v => v === 255));
});

test('a broken widget shows its error, the others stay', async () => {
    const html = await renderer.html(dash(tile('a', 'graph', { measurement: '<b>x' }), tile('b', 'graph', {}), tile('c', 'nope'), tile('d', 'clock')));
    assert.match(html, /no data for &lt;b&gt;x/);
    assert.match(html, /not configured: Measurement/);
    assert.match(html, /unknown widget type: nope/);
    assert.match(html, /15:30/);
});

test('data is reused for a while, per language', async () => {
    const d = dash(tile('a', 'graph', { measurement: 't' }));
    await renderer.html(d);
    await renderer.png(d, d.widgets[0]);
    assert.equal(src.calls.length, 1);
    await renderer.html({ ...d, lang: 'de' });
    assert.equal(src.calls.length, 2);
});

test('zoom: larger font and the way back in the language of the dashboard', async () => {
    const d = { ...dash(tile('a', 'clock')), lang: 'de' as const };
    const html = await renderer.zoomHtml(d, d.widgets[0]!);
    assert.match(html, /--font-scale: 2.5;/);
    assert.match(html, /zurück/);
    assert.ok(dark(decode(await renderer.png(d, d.widgets[0])).pixels) > 5000);
});

test('the error picture', async () => {
    assert.ok(dark(decode(await errorPng('Boom <x>')).pixels) > 500);
});

test('a dashboard file of the Python server works unchanged', async () => {
    const dir = new URL('../config/dashboards/', import.meta.url).pathname;
    const old = new Store(dir, type => WIDGETS.has(type)).load('example');
    old.widgets = old.widgets.filter(w => !['weather', 'daylight', 'calendar', 'grafana'].includes(w.type)); // no network
    assert.ok(old.widgets.length);
    assert.doesNotMatch(await renderer.html(old), /unknown widget|not configured/);
    assert.equal(decode(await renderer.png(old)).w, 758);
});
