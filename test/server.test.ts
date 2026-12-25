import { envOf, FakeSource } from './helpers.ts';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { Renderer } from '../src/render.ts';
import { createServer, tileAt } from '../src/server.ts';
import { newDashboard, Store } from '../src/store.ts';
import { WIDGETS } from '../src/widgets/index.ts';

const servers: { close(): unknown }[] = [];
after(() => servers.forEach(s => s.close()));

let store: Store;
let base = '';
const source = new FakeSource();
source.objects = { 'x.0.t': { id: 'x.0.t', name: 'Außen "Nord"', unit: '°C' } };
source.states = { a: 1 };

async function start(editorPassword = '', language = 'en') {
    store = new Store(mkdtempSync(join(tmpdir(), 'kd-')), t => WIDGETS.has(t));
    const log = { warn: () => {}, error: () => {} };
    const server = createServer({ store, source, renderer: new Renderer(envOf(source)), editorPassword, language, log });
    await new Promise<void>(ok => server.listen(0, '0.0.0.0', ok));
    servers.push(server);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
const PROXY = { 'X-Forwarded-Prefix': '/proxy/kindledashboard.0' };
/** A request as the ioBroker admin passes it on. */
async function ask(method: string, path: string, body?: unknown, headers: Record<string, string> = PROXY) {
    const res = await fetch(base + path, {
        method, redirect: 'manual', body: body === undefined ? undefined : JSON.stringify(body),
        headers: { ...(body !== undefined && { 'Content-Type': 'application/json' }), ...headers },
    });
    const type = res.headers.get('content-type')!;
    return { status: res.status, type, headers: res.headers, body: type.includes('json') ? ((await res.json()) as any) : type.startsWith('image') ? Buffer.from(await res.arrayBuffer()) : await res.text() };
}
const clock = (id: string, x = 0) => ({ id, type: 'clock', pos: { x, y: 0, w: 4, h: 4 }, config: {} });
beforeEach(() => start());

test('create, arrange, configure and delete a dashboard', async () => {
    assert.deepEqual((await ask('POST', '/api/dashboards', { name: ' küche ' })).body, { name: 'küche' });
    assert.equal((await ask('POST', '/api/dashboards', { name: 'küche' })).status, 409);
    for (const name of ['', '../x', 'a b']) assert.equal((await ask('POST', '/api/dashboards', { name })).status, 400, name);
    const d = '/api/dashboards/k%C3%BCche';
    assert.equal((await ask('PUT', `${d}/layout`, { widgets: [clock('w1'), { ...clock('w2', 4), type: 'graph' }] })).status, 200);
    assert.deepEqual((await ask('PATCH', `${d}/widgets/w2`, { config: { measurement: 'x.0.t', hours: '48', unit: '' } })).body.config, { measurement: 'x.0.t', hours: 48 });
    for (const config of [{ measurement: 'x', hours: 'viel' }, { hours: 1 }, [], undefined]) {
        assert.equal((await ask('PATCH', `${d}/widgets/w2`, { config })).status, 400);
    }
    assert.equal((await ask('PATCH', `${d}/widgets/nope`, { config: {} })).status, 404);
    assert.deepEqual((await ask('PATCH', d, { lang: 'de' })).body, { saved: true, dither: 'gray16', lang: 'de' });
    for (const bad of [{ lang: 'fr' }, { name: 'x' }]) assert.equal((await ask('PATCH', d, bad)).status, 400);
    for (const widgets of [undefined, {}, [{}], [clock('a'), clock('a')]]) assert.equal((await ask('PUT', `${d}/layout`, { widgets })).status, 400);
    assert.deepEqual((await ask('PATCH', `${d}/theme`, { preset: 'terminal', density: 'roomy' })).body.theme, { preset: 'terminal', density: 'roomy' });
    assert.deepEqual((await ask('PATCH', `${d}/theme`, { density: null })).body.theme, { preset: 'terminal' });
    assert.equal((await ask('PATCH', `${d}/theme`, { preset: 'x' })).status, 400);
    const saved = (await ask('GET', d)).body;
    assert.deepEqual([saved.widgets.length, saved.lang, saved.theme], [2, 'de', { preset: 'terminal' }]);
    assert.equal((await ask('DELETE', d)).status, 200);
    assert.equal((await ask('GET', d)).status, 404);
    assert.equal((await ask('DELETE', d)).status, 404);
});

test('widget form: values, defaults, escaping, data point search', async () => {
    store.save('d', { ...newDashboard('d'), widgets: [
        { ...clock('g'), type: 'graph', config: { measurement: '"><script>', hours: 0.5 } },
        { ...clock('c', 4), type: 'calendar', config: { date_time_format: 'german', password: 'klartext' } },
        { ...clock('f', 8), type: 'grafana' },
    ] });
    const form = async (id: string) => (await ask('GET', `/api/dashboards/d/widgets/${id}/config-form`)).body as string;
    const graph = await form('g');
    assert.match(graph, /name="measurement" value="&quot;&gt;&lt;script&gt;"[^>]*data-points="iob-history"[^>]* required>/);
    assert.match(graph, /<datalist id="cfg-measurement-list">/);
    assert.match(graph, /name="hours" value="0.5"\s+step="1" min="1" max="168"/);
    assert.match(graph, /name="scale" value="1"/);
    assert.doesNotMatch(graph, /grafana_token/);
    const calendar = await form('c');
    assert.match(calendar, /<option value="german" selected>German<\/option>/);
    assert.match(calendar, /type="password"\s+id="cfg-password"/);
    assert.match(await form('f'), /type="text"\s+id="cfg-token" name="token" value="\$grafana_token"/);
    assert.deepEqual((await ask('GET', '/api/datapoints?q=nord&logged=1')).body, Object.values(source.objects));
});

test('editor page: chosen dashboard, only relative addresses', async () => {
    assert.match((await ask('GET', '/editor')).body, /No dashboards yet/);
    for (const name of ['a', 'b']) store.save(name, newDashboard(name));
    const page = (await ask('GET', '/editor?name=b&instance=0')).body as string;
    assert.match(page, /data-dashboard="b"/);
    assert.match((await ask('GET', '/editor?name=nope')).body, /data-dashboard="a"/);
    assert.match(page, /data-add="heatpump_week"/);
    // Behind the admin the page lives below /proxy/kindledashboard.0/, so "/api" would miss us.
    const files = ['editor.js', 'editor.css', 'gridstack.min.css'].map(async f => (await ask('GET', `/static/${f}`)).body as string);
    for (const text of [page, ...(await Promise.all(files))]) assert.doesNotMatch(text, /(["'`(]|=\s*)\/(api|static|dash|editor|tap)\b/);
    for (const [, path] of page.matchAll(/(?:src|href)="(static\/[^"]+)"/g)) assert.equal((await ask('GET', `/${path}`)).status, 200, path);
    assert.equal((await ask('GET', '/')).headers.get('location'), 'editor');
});

test('Kindle setup: finished config file, guide in the language of ioBroker', async () => {
    store.save('küche', newDashboard('küche'));
    const lan = Object.values(networkInterfaces()).flat().find(i => i?.family === 'IPv4' && !i.internal)?.address ?? 'IP-OF-IOBROKER';
    const conf = await ask('GET', '/api/dashboards/k%C3%BCche/kindle.conf');
    assert.match(conf.headers.get('content-disposition')!, /attachment; filename="kindledashboard\.conf"/);
    const lines = (conf.body as string).split('\n').filter(l => l && !l.startsWith('#'));
    assert.deepEqual(lines, [`server_url=http://${lan}:${new URL(base).port}`, 'dashboard=küche', 'device_id=kindle', 'poll_interval=60']);
    assert.equal((await ask('GET', '/api/dashboards/nope/kindle.conf')).status, 404);
    assert.equal((await ask('GET', '/api/dashboards/k%C3%BCche/kindle.conf', undefined, {})).status, 403);
    const page = (await ask('GET', '/editor')).body as string;
    assert.match(page, /Set up a Kindle/);
    assert.ok(page.includes(lines[0]!) && page.includes('href="api/dashboards/k%C3%BCche/kindle.conf"'));
    await start('', 'de');
    assert.match((await ask('GET', '/editor')).body, /Kindle einrichten[^]*Lege zuerst ein Dashboard an/);
});

test('picture, zoom by tapping, and back', async () => {
    store.save('d', { ...newDashboard('d'), widgets: [clock('w1'), { ...clock('w2', 6), type: 'iobroker', config: { state_id: 'a' } }] });
    const png = async (q = '') => (await ask('GET', `/dash/d.png${q}`, undefined, {})).body as Buffer;
    const tap = (x: number, y: number, device: unknown = 'k') => ask('POST', '/tap/d', { device, x, y }, {});
    const whole = await png();
    const zoomed = (await tap(500, 100)).body as Buffer;
    assert.ok(!zoomed.equals(whole));
    assert.ok((await png('?device=k')).equals(zoomed), 'the next refresh stays enlarged');
    assert.ok((await png('?device=other')).length !== zoomed.length);
    assert.ok(((await tap(10, 10)).body as Buffer).equals(zoomed), 'a tap inside stays');
    assert.ok(!((await tap(10, 1000)).body as Buffer).equals(zoomed), 'the strip leads back');
    await tap(700, 900); // no widget there
    assert.ok(!(await png('?device=k')).equals(zoomed));
    // The enlarged widget is removed in the editor.
    await tap(500, 100);
    store.save('d', { ...newDashboard('d'), widgets: [clock('w1')] });
    assert.equal((await ask('GET', '/dash/d.png?device=k')).status, 200);
    for (const device of [null, '', 5]) assert.equal((await tap(1, 1, device)).status, 400);
    assert.equal((await ask('POST', '/tap/nope', { device: 'k', x: 1, y: 1 })).status, 404);
    assert.equal((await ask('GET', '/dash/nope.png')).status, 404);
    writeFileSync(join(store.dir, 'broken.json'), '{');
    const broken = await ask('GET', '/dash/broken.png');
    assert.deepEqual([broken.status, broken.type], [200, 'image/png']);
});

test('tileAt: edges belong to the tile on their right', () => {
    const d = { ...newDashboard('d'), size: { w: 120, h: 160 }, widgets: [clock('a'), clock('b', 4)] };
    assert.deepEqual([0, 39, 40, 79, 80, -1].map(x => tileAt(d, x, 0)?.id), ['a', 'a', 'b', 'b', undefined, undefined]);
    assert.equal(tileAt(d, 0, 40), undefined);
});

test('access: the Kindle needs nothing, the editor the admin or the password', async () => {
    const closed = ['/editor', '/api/dashboards/d', '/api/datapoints', '/preview/d'];
    const lan = Object.values(networkInterfaces()).flat().find(i => i?.family === 'IPv4' && !i.internal)?.address;
    store.save('d', newDashboard('d'));
    for (const path of closed) {
        assert.equal((await ask('GET', path, undefined, {})).status, 403, path);
        assert.equal((await ask('GET', path)).status, 200, path);
    }
    if (lan) { // the admin may also reach us by the address of this machine
        base = base.replace('127.0.0.1', lan);
        assert.equal((await ask('GET', '/editor')).status, 200);
    }
    for (const path of ['/dash/d.png', '/health']) assert.equal((await ask('GET', path, undefined, {})).status, 200, path);

    await start('pass:wört');
    store.save('d', newDashboard('d'));
    const login = (pw: string) => ({ Authorization: `Basic ${Buffer.from(`x:${pw}`).toString('base64')}` });
    for (const path of closed) {
        const res = await ask('GET', path, undefined, {});
        assert.deepEqual([res.status, res.headers.get('www-authenticate')?.slice(0, 5)], [401, 'Basic'], path);
        assert.equal((await ask('GET', path, undefined, login('falsch'))).status, 401, path);
        assert.equal((await ask('GET', path, undefined, login('pass:wört'))).status, 200, path);
    }
});

test('the setup script on the computer gets the names of the dashboards', async () => {
    const list = () => ask('GET', '/dashboards', undefined, {});
    assert.equal((await list()).body, 'kindledashboard\n');
    for (const name of ['küche', 'd']) store.save(name, newDashboard(name));
    const { status, type, body } = await list();
    assert.deepEqual([status, type, body], [200, 'text/plain; charset=utf-8', 'kindledashboard\nd\nküche\n']);
});

test('bad requests', async () => {
    const form = await fetch(`${base}/api/dashboards`, { method: 'POST', headers: { ...PROXY, 'Content-Type': 'text/plain' }, body: '{"name":"x"}' });
    assert.equal(form.status, 415, 'a foreign website cannot write');
    const raw = (body: string) => fetch(`${base}/tap/d`, { method: 'POST', body });
    assert.deepEqual([(await raw('{')).status, (await raw('[]')).status, (await raw('"' + 'x'.repeat(2e6) + '"')).status], [400, 400, 413]);
    for (const path of ['/static/..%2f..%2fpackage.json', '/static/%2e%2e/templates/editor.html', '/static/fonts', '/static/editor.js%00', '/nope', '/api', '/api/x', '/dash/..%2Fd.png', '/%zz']) {
        assert.ok([400, 404].includes((await ask('GET', path)).status), path);
    }
    assert.equal((await ask('POST', '/editor', {})).status, 404);
});
