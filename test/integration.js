// Starts the built adapter under a real js-controller.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import path from 'node:path';
import { tests } from '@iobroker/testing';

const PORT = 18080;
const BASE = `http://127.0.0.1:${PORT}`;
const PROXY = { 'X-Forwarded-Prefix': '/proxy/kindledashboard.0', 'Content-Type': 'application/json' };
const get = async (url, headers = {}) => fetch(BASE + url, { headers });
const send = async (method, url, body) =>
    (await fetch(BASE + url, { method, headers: PROXY, body: JSON.stringify(body) })).json();

tests.integration(path.join(import.meta.dirname, '..'), {
    controllerVersion: 'latest',
    defineAdditionalTests({ suite }) {
        suite('Dashboard', getHarness => {
            let harness;
            before(async function () {
                this.timeout(60_000);
                harness = getHarness();
                await harness.changeAdapterConfig('kindledashboard', { native: { port: PORT } });
                await harness.objects.setObjectAsync('x.0.temp', {
                    type: 'state',
                    common: { name: { en: 'Garden', de: 'Garten' }, type: 'number', unit: '°C', role: 'value', read: true, write: false },
                    native: {},
                });
                await harness.states.setStateAsync('x.0.temp', { val: 21.5, ack: true });
                await harness.startAdapterAndWait();
                for (let i = 0; i < 50 && !(await get('/health').catch(() => null)); i++) {
                    await new Promise(resolve => setTimeout(resolve, 200));
                }
            });

            it('shows a data point', async () => {
                await send('POST', '/api/dashboards', { name: 'test' });
                const saved = await send('PUT', '/api/dashboards/test/layout', {
                    widgets: [
                        { id: 'a', type: 'iobroker', pos: { x: 0, y: 0, w: 6, h: 4 }, config: { state_id: 'x.0.temp' } },
                        { id: 'b', type: 'graph', pos: { x: 6, y: 0, w: 6, h: 4 }, config: { measurement: 'x.0.temp' } },
                    ],
                });
                assert.deepEqual(saved, { saved: true });
                const html = await (await get('/preview/test', PROXY)).text();
                assert.match(html, /Garden/);
                assert.match(html, /21\.5°C/);
                assert.match(html, /no history instance/);
                const png = await get('/dash/test.png');
                assert.equal(png.headers.get('content-type'), 'image/png');
            }).timeout(20_000);

            it('suggests data points', async () => {
                assert.deepEqual(await (await get('/api/datapoints?q=garden temp', PROXY)).json(), [
                    { id: 'x.0.temp', name: 'Garden', unit: '°C' },
                ]);
                assert.deepEqual(await (await get('/api/datapoints?q=garden&logged=1', PROXY)).json(), []);
            });

            it('keeps the editor closed to the network', async () => {
                assert.equal((await get('/editor')).status, 403);
            });

            it('frees the port when stopped', async () => {
                await harness.stopAdapter();
                await assert.rejects(get('/health'));
                assert.deepEqual(harness.getLogs('error'), []);
            }).timeout(20_000);
        });

        suite('Settings', getHarness => {
            it('passwords arrive in clear text, the history instance decides what is logged', async () => {
                const harness = getHarness();
                let token;
                const grafana = createServer((req, res) => {
                    token = req.headers.authorization;
                    res.writeHead(200, { 'Content-Type': 'image/png' }).end('x');
                });
                await new Promise(resolve => grafana.listen(0, '127.0.0.1', resolve));
                await harness.changeAdapterConfig('kindledashboard', {
                    native: { port: PORT, editorPassword: 'tür', grafanaToken: 'geheim', historyInstance: 'history.0' },
                });
                await harness.objects.setObjectAsync('x.0.power', {
                    type: 'state',
                    common: {
                        name: 'Power', type: 'number', unit: 'W', role: 'value', read: true, write: false,
                        custom: { 'history.0': { enabled: true, aliasId: 'pump' } },
                    },
                    native: {},
                });
                const stored = (await harness.objects.getObjectAsync('system.adapter.kindledashboard.0')).native;
                assert.notEqual(stored.grafanaToken, 'geheim');
                await harness.startAdapterAndWait();
                for (let i = 0; i < 50 && !(await get('/health').catch(() => null)); i++) {
                    await new Promise(resolve => setTimeout(resolve, 200));
                }
                const login = pw => ({ Authorization: `Basic ${Buffer.from(`x:${pw}`).toString('base64')}` });
                assert.equal((await get('/editor', login('falsch'))).status, 401);
                assert.equal((await get('/editor', login('tür'))).status, 200);

                assert.deepEqual(await (await get('/api/datapoints?q=pump&logged=1', PROXY)).json(), [
                    { id: 'x.0.power', name: 'Power', unit: 'W', alias: 'pump' },
                ]);

                await send('POST', '/api/dashboards', { name: 'g' });
                const config = {
                    base_url: `http://127.0.0.1:${grafana.address().port}`,
                    dashboard_uid: 'u',
                    dashboard_slug: 's',
                    panel_id: 1,
                };
                await send('PUT', '/api/dashboards/g/layout', {
                    widgets: [{ id: 'a', type: 'grafana', pos: { x: 0, y: 0, w: 6, h: 4 }, config }],
                });
                await get('/preview/g', PROXY);
                grafana.close();
                assert.equal(token, 'Bearer geheim');
            }).timeout(60_000);
        });
    },
});
