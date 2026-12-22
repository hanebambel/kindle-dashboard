import { envOf, freeze } from './helpers.ts';
import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';
import { clock } from '../src/widgets/clock.ts';
import { grafana } from '../src/widgets/grafana.ts';
import { WidgetError } from '../src/widgets/types.ts';
import { daylight, forgetPlaces, weather } from '../src/widgets/weather.ts';

let asked: URL[] = [];
/** Answers every request with `answer(url)`. */
function web(answer: (url: URL, init: any) => unknown) {
    asked = [];
    mock.method(globalThis, 'fetch', async (url: string | URL, init: any) => {
        asked.push(new URL(url));
        const body = answer(new URL(url), init);
        if (body instanceof Error) throw body;
        return body instanceof Response ? body : Response.json(body);
    });
}
beforeEach(() => {
    mock.restoreAll();
    forgetPlaces();
    freeze('2026-12-21T09:05:07+01:00');
});

const DECEMBER = {
    time: ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25', '2026-12-26', '2026-12-27'],
    daylight_duration: [30066.03, 30065.43, 30070.32, 30080.71, 30096.66, 30118.18, 30145.3] as (number | null)[],
    sunrise: ['08:01', '08:02', '08:02', '08:03', '08:03', '08:03', '08:04'].map((t, i) => `2026-12-${21 + i}T${t}`),
    sunset: ['16:22', '16:22', '16:23', '16:23', '16:24', '16:25', '16:25'].map((t, i) => `2026-12-${21 + i}T${t}`),
};
const FORECAST = {
    current: { temperature_2m: -0.4, weather_code: 85 },
    daily: {
        time: ['2026-12-21', '2026-12-22'], temperature_2m_max: [3.6, 1.2], temperature_2m_min: [-2.5, -4], weather_code: [3, 999],
        sunrise: DECEMBER.sunrise.slice(0, 2), sunset: DECEMBER.sunset.slice(0, 2), daylight_duration: DECEMBER.daylight_duration.slice(0, 2),
    },
};
const HERE = { lat: 48.137, lon: '11.575', lang: 'de' };
const sky = async (cfg: object = {}) => (await weather.fetch({ ...HERE, ...cfg }, envOf())) as any;
const light = async (daily: object, cfg: object = {}) => {
    web(() => ({ daily }));
    return (await daylight.fetch({ ...HERE, ...cfg }, envOf())) as any;
};

test('clock', async () => {
    assert.deepEqual(await clock.fetch({ lang: 'de' }, envOf()), { time: '09:05', date: 'Montag, 21. Dezember' });
    assert.deepEqual(await clock.fetch({ format: 'HH:mm:ss' }, envOf()), { time: '09:05:07', date: '2026-12-21' });
});

test('weather: forecast in German', async () => {
    web(() => FORECAST);
    const ctx = await sky({ place: 'Zuhause' });
    assert.deepEqual([ctx.current_temp, ctx.current_label, ctx.place], [0, 'Schneeschauer', 'Zuhause']);
    assert.match(ctx.current_icon_svg, /<svg/);
    assert.deepEqual(ctx.forecast.map((d: any) => [d.date_label, d.max, d.min]), [['Mo 21.', 4, -2], ['Di 22.', 1, -4]]);
    assert.match(ctx.forecast[1].icon_svg, /<svg/); // unknown code: cloud
    assert.deepEqual([ctx.sun.sunrise, ctx.sun.sunset, ctx.sun.length, ctx.sun.length_label], ['08:01', '16:22', '8 h 21 min', 'Tageslänge']);
    assert.deepEqual(['latitude', 'longitude', 'timezone', 'forecast_days'].map(k => asked[0]!.searchParams.get(k)), ['48.137', '11.575', 'auto', '3']);
    const en = await sky({ lang: 'en' });
    assert.deepEqual([en.forecast[0].date_label, en.place, en.sun.sunrise_label], ['12-21', null, 'Sunrise']);
});

test('weather: sun times missing or polar night', async () => {
    web(() => ({ ...FORECAST, daily: { ...FORECAST.daily, daylight_duration: undefined } }));
    assert.equal((await sky()).sun.length, '8 h 21 min'); // sunset minus sunrise
    for (const sun of [{ sunrise: undefined }, { sunrise: ['2026-12-21T00:00'], sunset: ['2026-12-21T00:00'] }, { sunset: [null] }]) {
        web(() => ({ ...FORECAST, daily: { ...FORECAST.daily, ...sun } }));
        assert.equal((await sky()).sun, null);
    }
});

test('weather: a town is looked up once and wins over coordinates', async () => {
    web(url => (url.host.startsWith('geocoding') ? { results: [{ latitude: 1.5, longitude: 2.5 }] } : FORECAST));
    assert.equal((await sky({ location: ' München ' })).place, 'München');
    await sky({ location: 'münchen' });
    assert.deepEqual(asked.map(u => u.host.split('.')[0]), ['geocoding-api', 'api', 'api']);
    assert.equal(asked[0]!.searchParams.get('name'), 'München');
    assert.equal(asked[1]!.searchParams.get('latitude'), '1.5');
});

test('weather: failures say what is wrong', async () => {
    web(() => ({}));
    await assert.rejects(sky({ location: 'Nirgendwo' }), /could not find the town Nirgendwo/);
    await assert.rejects(sky(), /no forecast/);
    await assert.rejects(weather.fetch({ lat: 1 }, envOf()), /location or latitude/);
    web(() => new Response('', { status: 502 }));
    await assert.rejects(sky(), /weather: HTTP 502/);
    web(() => new Response('<html>'));
    await assert.rejects(sky(), /unreadable/);
    web(() => Object.assign(new Error('x'), { name: 'TimeoutError' }));
    await assert.rejects(sky(), e => e instanceof WidgetError && /no answer/.test(e.message));
});

test('daylight: a flat week stays flat', async () => {
    const ctx = await light(DECEMBER);
    assert.deepEqual([ctx.title, ctx.change], ['Tageslänge · 7 Tage', '+1 min bis So']);
    const col = (key: string) => ctx.bars.map((b: any) => b[key]);
    assert.deepEqual(col('height'), ['35.06', '35.00', '35.53', '36.66', '38.38', '40.71', '43.65']);
    assert.deepEqual(col('value'), ['8:21', '8:21', '8:21', '8:21', '8:22', '8:22', '8:22']);
    assert.deepEqual(col('day'), ['Heute', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So']);
    assert.deepEqual(col('sun')[0], ['08:01', '16:22']);
    const en = await light(DECEMBER, { lang: 'en' });
    assert.deepEqual([en.change, en.bars[1].day], ['+1 min by Sun', 'Tue']);
});

test('daylight: shorter days, gaps, small changes', async () => {
    const d = [44333.31, 44126.53, 43918.89, 43710.52, 43501.54, 43292.09, 43082.28];
    const fall = await light({ ...DECEMBER, daylight_duration: d });
    assert.equal(fall.change, '−21 min bis So');
    assert.deepEqual(fall.bars.map((b: any) => b.height), ['100.00', '89.26', '78.47', '67.64', '56.78', '45.90', '35.00']);
    assert.equal((await light({ ...DECEMBER, daylight_duration: [100, 1, 1, 1, 1, 1, 114.68] })).change, '±0 min bis So');
    const gap = await light({ ...DECEMBER, daylight_duration: [null, ...DECEMBER.daylight_duration.slice(1)] });
    assert.deepEqual([gap.change, gap.bars[0].height, gap.bars[0].value], [null, null, '–']);
    await assert.rejects(light({ time: DECEMBER.time }), /no day lengths/);
});

const PANEL = { base_url: 'http://g:3000/', dashboard_uid: 'a/b', dashboard_slug: 's', panel_id: 2, token: '$known' };

test('grafana: panel image with the token from the settings', async () => {
    let auth = '';
    web((_, init) => ((auth = init.headers.Authorization), new Response('png', { headers: { 'content-type': 'image/png' } })));
    assert.deepEqual(await grafana.fetch(PANEL, envOf()), { src: `data:image/png;base64,${btoa('png')}` });
    assert.equal(auth, 'Bearer geheim');
    assert.equal(asked[0]!.pathname, '/render/d-solo/a%2Fb/s');
    assert.deepEqual([asked[0]!.searchParams.get('panelId'), asked[0]!.searchParams.get('tz')], ['2', 'Europe/Berlin']);
});

test('grafana: failures', async () => {
    web(() => new Response('', { status: 401 }));
    await assert.rejects(grafana.fetch(PANEL, envOf()), /grafana: HTTP 401/);
    web(() => new Response('login', { headers: { 'content-type': 'text/html' } }));
    await assert.rejects(grafana.fetch(PANEL, envOf()), /not an image/);
    await assert.rejects(grafana.fetch({ ...PANEL, base_url: 'g' }, envOf()), /invalid base URL/);
});
