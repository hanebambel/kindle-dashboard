import { energyWh, midnight, staleNote, type Source } from '../source.ts';
import { weekday } from './labels.ts';
import { fmt, isGerman, text, WidgetError, type Config, type Field, type Widget } from './types.ts';

const point = (title: string, name: string): Field => ({
    type: 'string',
    title,
    format: 'iob-history',
    default: name,
});

// The defaults are the alias names the lambdawp adapter's values are logged under here.
const POWER_IN = point('Electrical power (W)', 'lambda_power_in');
const PRICE = point('Electricity price (€/kWh)', 'strompreis_wp');
const TITLE: Field = { type: 'string', title: 'Title (empty = automatic)' };
const VALUES: Record<string, Field> = {
    power_out: point('Heat output (kW)', 'lambda_power_out'),
    power_in: POWER_IN,
    cop: point('COP', 'lambda_cop'),
    buffer_top: point('Buffer top (°C)', 'lambda_puffer_oben'),
    buffer_bottom: point('Buffer bottom (°C)', 'lambda_puffer_unten'),
    hot_water: point('Hot water (°C)', 'lambda_bw_temp'),
    outside: point('Outside (°C)', 'lambda_aussentemperatur'),
};

const LABELS = {
    en: {
        title: 'Heat pump',
        heat: 'Heat kW',
        power: 'Power kW',
        buffer: 'Buffer top/bottom',
        hot_water: 'Hot water',
        outside: 'Outside',
        today: 'Today',
        yesterday: 'Yesterday',
        week: 'Heat pump · 7 days',
        avg: 'avg',
    },
    de: {
        title: 'Wärmepumpe',
        heat: 'Wärme kW',
        power: 'Strom kW',
        buffer: 'Puffer oben/unten',
        hot_water: 'Warmwasser',
        outside: 'Außen',
        today: 'Heute',
        yesterday: 'Gestern',
        week: 'Wärmepumpe · 7 Tage',
        avg: 'Ø',
    },
};

const DAYS = 7; // bars in the week tile, today included

interface Energy {
    kwh: string;
    cost: string | null;
}

function energy(kwh: number | null, price: number | null, german: boolean): Energy {
    return { kwh: fmt(kwh, 1, german), cost: kwh !== null && price ? fmt(kwh * price, 2, german) : null };
}

/** The adapter reports 0 while the compressor is off and spikes (30+) at start-up; neither is worth showing. */
// ponytail: fixed 0..10 window; derive it from the two powers if it misfires.
const plausibleCop = (cop: number | null): number | null => (cop !== null && cop > 0 && cop <= 10 ? cop : null);

/** The field of the dashboard file, or the default for files that do not have it. */
const idOf = (cfg: Config, key: string, field: Field): string => text(cfg, key) || String(field.default);

async function lastValue(source: Source, id: string): Promise<number | null> {
    return (await source.last(id))?.val ?? null;
}

export const heatpump: Widget = {
    type: 'heatpump',
    template: 'widgets/heatpump.html',
    cacheTtl: 60,
    schema: { properties: { title: TITLE, ...VALUES, price: PRICE } },

    async fetch(cfg, { source }) {
        const german = isGerman(cfg);
        const labels = LABELS[german ? 'de' : 'en'];
        const powerId = idOf(cfg, 'power_in', POWER_IN);
        const [today, yesterday] = [midnight(), midnight(1)];
        const [readings, todayWh, yesterdayWh, price] = await Promise.all([
            Promise.all(Object.entries(VALUES).map(async ([key, f]) => [key, await source.last(idOf(cfg, key, f))] as const)),
            energyWh(source, powerId, today, Date.now()),
            energyWh(source, powerId, yesterday, today),
            lastValue(source, idOf(cfg, 'price', PRICE)),
        ]);
        const known = readings.flatMap(([, r]) => (r ? [r.ts] : []));
        if (!known.length) {
            throw new WidgetError('no heat pump data in the history');
        }
        const v = Object.fromEntries(readings.map(([key, r]) => [key, r?.val ?? null]));
        return {
            title: text(cfg, 'title') || labels.title,
            labels,
            power_out: fmt(v.power_out, 1, german),
            power_in: fmt(v.power_in == null ? null : v.power_in / 1000, 2, german),
            cop: fmt(plausibleCop(v.cop ?? null), 1, german),
            buffer_top: fmt(v.buffer_top, 0, german),
            buffer_bottom: fmt(v.buffer_bottom, 0, german),
            hot_water: fmt(v.hot_water, 0, german),
            outside: fmt(v.outside, 1, german),
            stale: staleNote(Math.max(...known), german),
            // No reading yet today (just after midnight) is zero, not unknown.
            today: energy((todayWh ?? 0) / 1000, price, german),
            yesterday: energy(yesterdayWh === null ? null : yesterdayWh / 1000, price, german),
        };
    },
};

/** Consumption per day as bars; the last bar is today so far. */
export const heatpumpWeek: Widget = {
    type: 'heatpump_week',
    template: 'widgets/heatpump_week.html',
    cacheTtl: 60,
    schema: { properties: { title: TITLE, power_in: POWER_IN, price: PRICE } },

    async fetch(cfg, { source }) {
        const german = isGerman(cfg);
        const labels = LABELS[german ? 'de' : 'en'];
        const id = idOf(cfg, 'power_in', POWER_IN);
        const starts = Array.from({ length: DAYS }, (_, i) => midnight(DAYS - 1 - i));
        const [latest, price, wh] = await Promise.all([
            source.last(id),
            lastValue(source, idOf(cfg, 'price', PRICE)),
            Promise.all(starts.map((start, i) => energyWh(source, id, start, starts[i + 1] ?? Date.now()))),
        ]);
        if (!latest) {
            throw new WidgetError(`no data for ${id}`);
        }
        const kwh = wh.map((v, i) => (v === null ? (i === DAYS - 1 ? 0 : null) : v / 1000));
        // The average is over complete days only: today is still running.
        const complete = kwh.slice(0, -1).filter(v => v !== null);
        const avg = complete.length ? complete.reduce((a, b) => a + b, 0) / complete.length : null;
        const top = Math.max(...kwh.map(v => v ?? 0)) || 1; // the tallest bar fills the plot
        return {
            title: text(cfg, 'title') || labels.week,
            labels,
            stale: staleNote(latest.ts, german),
            avg: avg ? { ...energy(avg, price, german), height: ((avg / top) * 100).toFixed(2) } : null,
            bars: kwh.map((v, i) => ({
                left: ((i / DAYS) * 100).toFixed(2),
                // A day without data gets no bar, not a zero bar.
                height: v === null ? null : ((v / top) * 100).toFixed(2),
                value: fmt(v, 1, german),
                day: i === DAYS - 1 ? labels.today : weekday(new Date(starts[i]!).getDay(), german),
                today: i === DAYS - 1,
            })),
        };
    },
};
