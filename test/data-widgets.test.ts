import { envOf, FakeSource, freeze } from './helpers.ts';
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { energyWh, forgetFinishedDays, hold, HOUR, midnight, MINUTE } from '../src/source.ts';
import { graph, xTicks, yTicks } from '../src/widgets/graph.ts';
import { heatpump, heatpumpWeek } from '../src/widgets/heatpump.ts';
import { iobroker } from '../src/widgets/iobroker.ts';
import { WidgetError } from '../src/widgets/types.ts';

let now = 0;
beforeEach(() => {
    now = freeze('2026-12-20T15:30:00+01:00'); // a Sunday
    forgetFinishedDays();
});
/** A source where `id` was logged with these [ts, value]. */
const logged = (readings: FakeSource['readings']) => Object.assign(new FakeSource(), { readings });

test('hold: the last value stays valid, also the one from before the range', () => {
    const p = (ts: number, val: number | null) => ({ ts, val });
    assert.deepEqual(hold([p(30, 5), p(10, null), p(-7, 1)], 0, 50, 10), [1, 1, 1, 5, 5]);
    assert.deepEqual(hold([p(20, 5)], 0, 45, 10), [null, null, 5, 5, 5], 'nothing before the first reading');
    assert.deepEqual(hold([p(-7, 1), p(60, 9)], 0, 30, 10), [null, null, null], 'a dead sensor is not extended');
});

test('energy: constant 1000 W is 24 kWh a day, 23 and 25 on the days the clocks change', async () => {
    for (const [day, kwh] of [['2026-12-19', 24], ['2026-03-29', 23], ['2026-10-25', 25]] as const) {
        freeze(`${day}T12:00:00Z`);
        const start = midnight();
        freeze(new Date(start + 40 * HOUR).toISOString());
        const end = midnight(0);
        const src = logged({ p: [[start - HOUR, 1000], [start + 5 * HOUR, 1000]] });
        assert.equal(await energyWh(src, 'p', start, end), kwh * 1000, day);
    }
});

test('energy: a pause counts as a pause, days that are over are read once', async () => {
    const [start, end] = [midnight(1), midnight()];
    const src = logged({ p: [[start, 2000], [start + HOUR, 0], [end - HOUR, 600]] });
    assert.equal(await energyWh(src, 'p', start, end), 2600);
    assert.equal(await energyWh(src, 'p', start, end), 2600);
    assert.equal(src.calls.length, 1);
    // Today is still running: read again, and the running minute counts only as far as it is over.
    const today = logged({ p: [[end, 1000]] });
    assert.equal(await energyWh(today, 'p', end, end + 90 * 1000), 25);
    await energyWh(today, 'p', end, now);
    await energyWh(today, 'p', end, now);
    assert.equal(today.calls.length, 3);
});

test('graph: round ticks, German numbers, unit and title from the data point', async () => {
    const src = logged({ t: [2, 4, 9, 6.5].map((v, i) => [now - (4 - i) * 10 * MINUTE, v]) });
    src.objects.t = { id: 't', name: 'Garten', unit: '°C' };
    const ctx = (await graph.fetch({ measurement: 't', lang: 'de' }, envOf(src))) as any;
    assert.deepEqual([ctx.title, ctx.now, ctx.stale], ['Garten', '6,5°C', null]);
    assert.deepEqual(ctx.y_ticks, [{ label: '0', top: '100.00' }, { label: '5', top: '50.00' }, { label: '10', top: '0.00' }]);
    assert.equal(ctx.segments[0].y1, '80.00'); // 2 on an axis from 0 to 10
    assert.equal(ctx.segments.at(-1).y2, '35.00'); // 6.5
    for (const s of ctx.segments) for (const k of ['x1', 'x2']) assert.ok(s[k] >= 0 && s[k] <= 100);
});

test('graph: scaled values do not carry the unit of the raw ones', async () => {
    const src = logged({ p: [[now - HOUR, 500], [now - MINUTE, 1100]] });
    src.objects.p = { id: 'p', name: 'P', unit: 'W' };
    const fetch = async (cfg: object) => ((await graph.fetch({ measurement: 'p', ...cfg }, envOf(src))) as any).now;
    assert.equal(await fetch({}), '1100.0 W');
    assert.equal(await fetch({ scale: 0.001, decimals: 2 }), '1.10');
    assert.equal(await fetch({ scale: '0.001', decimals: 2, unit: ' kW' }), '1.10 kW');
});

test('graph: a dead sensor is marked and its line not extended', async () => {
    const src = logged({ t: [[now - 5.5 * HOUR, 3], [now - 4.5 * HOUR, 4]] });
    const ctx = (await graph.fetch({ measurement: 't', hours: 6, lang: 'de' }, envOf(src))) as any;
    assert.equal(ctx.stale, 'Stand 20.12. 11:00');
    assert.equal(ctx.now, '4,0');
    assert.ok(Math.max(...ctx.segments.map((s: any) => Number(s.x2))) < 27);
});

test('graph: a flat line still has an axis; errors name the data point', async () => {
    const src = logged({ t: [[now - HOUR, 21], [now, 21]], old: [[now - 90 * HOUR, 1]] });
    const ctx = (await graph.fetch({ measurement: 't' }, envOf(src))) as any;
    assert.deepEqual(ctx.y_ticks.map((t: any) => t.label), ['21', '22']);
    await assert.rejects(graph.fetch({ measurement: 'nope' }, envOf(src)), /no data for nope/);
    await assert.rejects(graph.fetch({ measurement: 'old' }, envOf(src)), /in the last 24 h/);
    await assert.rejects(graph.fetch({ measurement: 't', hours: 'x' }, envOf(src)), WidgetError);
});

test('axis ticks', () => {
    const cases: [number, number, number[]][] = [
        [2, 9, [0, 5, 10]],
        [20.3, 1836.7, [0, 1000, 2000]],
        [-16.6, 29.7, [-25, 0, 25, 50]],
        [28.2, 36.6, [25, 30, 35, 40]],
        [4.93, 5.08, [4.9, 5, 5.1]],
        [7, 7, [7, 8]],
    ];
    for (const [lo, hi, want] of cases) assert.deepEqual(yTicks(lo, hi), want);
    assert.deepEqual(xTicks(now - 24 * HOUR, now, true).map(t => t.label), ['18:00', '00:00', '06:00', '12:00']);
    assert.deepEqual(xTicks(now - 168 * HOUR, now, true).map(t => t.label), ['15.12.', '17.12.', '19.12.']);
    // On the day the clocks go back the labels stay on the full hours.
    const change = new Date('2026-10-25T20:00:00+01:00').getTime();
    assert.deepEqual(xTicks(change - 24 * HOUR, change, true).map(t => t.label), ['00:00', '06:00', '12:00', '18:00']);
});

const PUMP: Record<string, number> = {
    lambda_power_out: 4.7, lambda_power_in: 732, lambda_cop: 6.44, lambda_puffer_oben: 36.2,
    lambda_puffer_unten: 28.3, lambda_bw_temp: 49.9, lambda_aussentemperatur: 6.5, strompreis_wp: 0.32,
};
const pump = (over: Record<string, number | undefined> = {}, ts = now) =>
    logged(Object.fromEntries(Object.entries({ ...PUMP, ...over }).flatMap(([k, v]) => (v === undefined ? [] : [[k, [[ts, v]]]]))));

test('heat pump: values and energy, formatted', async () => {
    const src = pump();
    src.readings.lambda_power_in = [[midnight(1), 1000], [midnight(), 2000], [midnight() + 5 * HOUR, 0], [now, 732]];
    const { labels, ...ctx } = (await heatpump.fetch({ lang: 'de' }, envOf(src))) as any;
    assert.equal(labels.heat, 'Wärme kW');
    assert.deepEqual(ctx, {
        title: 'Wärmepumpe', power_out: '4,7', power_in: '0,73', cop: '6,4', buffer_top: '36', buffer_bottom: '28',
        hot_water: '50', outside: '6,5', stale: null,
        today: { kwh: '10,0', cost: '3,20' }, yesterday: { kwh: '24,0', cost: '7,68' },
    });
});

test('heat pump: missing, implausible and old values', async () => {
    const get = async (over: Record<string, number | undefined>, cfg = {}, ts = now) => (await heatpump.fetch({ lang: 'de', ...cfg }, envOf(pump(over, ts)))) as any;
    const idle = await get({ lambda_bw_temp: undefined, lambda_cop: 0, strompreis_wp: undefined });
    assert.deepEqual([idle.hot_water, idle.cop, idle.yesterday, idle.today.cost], ['–', '–', { kwh: '–', cost: null }, null]);
    const defrost = await get({ lambda_power_out: -16.6, lambda_cop: 36.87 });
    assert.deepEqual([defrost.power_out, defrost.cop], ['-16,6', '–']);
    const old = await get({}, {}, now - 2 * HOUR);
    assert.equal(old.stale, 'Stand 20.12. 13:30');
    const en = await get({}, { lang: 'en', title: 'Lambda' });
    assert.deepEqual([en.title, en.power_in, en.labels.hot_water], ['Lambda', '0.73', 'Hot water']);
    await assert.rejects(heatpump.fetch({}, envOf()), WidgetError);
});

test('heat pump: another data point can be chosen', async () => {
    const src = pump({ 'x.0.power': 1500 });
    const ctx = (await heatpump.fetch({ power_in: 'x.0.power' }, envOf(src))) as any;
    assert.equal(ctx.power_in, '1.50');
});

test('week: a bar per day, the average without today', async () => {
    const src = pump();
    // 1 kW from midnight for n hours a day; the third day has no reading at all.
    const hours = [10, 20, null, 5, 15, 10, 4];
    src.readings.lambda_power_in = hours.flatMap((h, i): [number, number][] =>
        h === null ? [] : [[midnight(6 - i), 1000], [midnight(6 - i) + h * HOUR, 0]]);
    src.readings.lambda_power_in.push([now, 0]);
    const ctx = (await heatpumpWeek.fetch({ lang: 'de' }, envOf(src))) as any;
    assert.equal(ctx.title, 'Wärmepumpe · 7 Tage');
    assert.deepEqual(ctx.bars.map((b: any) => b.day), ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'Heute']);
    assert.deepEqual(ctx.bars.map((b: any) => b.value), ['10,0', '20,0', '–', '5,0', '15,0', '10,0', '4,0']);
    assert.deepEqual(ctx.bars.map((b: any) => b.height), ['50.00', '100.00', null, '25.00', '75.00', '50.00', '20.00']);
    assert.deepEqual(ctx.avg, { kwh: '12,0', cost: '3,84', height: '60.00' });
    assert.deepEqual(ctx.bars.slice(0, 2).map((b: any) => b.left), ['0.00', '14.29']);
    await assert.rejects(heatpumpWeek.fetch({}, envOf()), WidgetError);
});

test('week: only today, just after midnight', async () => {
    now = freeze('2026-12-20T00:00:30+01:00');
    const ctx = (await heatpumpWeek.fetch({}, envOf(pump({}, now - MINUTE * 5)))) as any;
    assert.deepEqual([ctx.bars[6].value, ctx.bars[6].height], ['0.0', '0.00']);
});

test('data point tile: name and unit from the object, own texts win', async () => {
    const src = new FakeSource();
    src.states = { a: 21.300000000000001, b: true, c: null };
    src.objects = { a: { id: 'a', name: 'Wohnzimmer', unit: '°C' }, d: { id: 'd', name: 'D', unit: '' } };
    const get = (cfg: object) => iobroker.fetch({ lang: 'de', ...cfg }, envOf(src));
    assert.deepEqual(await get({ state_id: 'a' }), { value: '21,3', label: 'Wohnzimmer', unit: '°C' });
    assert.deepEqual(await get({ state_id: 'a', label: 'WZ', unit: ' Grad' }), { value: '21,3', label: 'WZ', unit: ' Grad' });
    assert.deepEqual(await get({ state_id: 'b' }), { value: 'an', label: 'b', unit: '' });
    assert.equal(((await get({ state_id: 'c' })) as any).value, '–');
    await assert.rejects(get({ state_id: 'd' }), /d has no value yet/);
    await assert.rejects(get({ state_id: 'nope' }), /no data point nope/);
});
