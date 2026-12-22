import { hhmm, hold, HOUR, MINUTE, staleNote } from '../source.ts';
import { fmt, isGerman, num, text, WidgetError, type Widget } from './types.ts';

const POINTS = 144; // intervals across the time span (24 h -> 10 min each)
const MAX_HOURS = 168;

/** Tick distance from the 1-2-2.5-5 series giving 2 to 4 intervals over span. */
function niceStep(span: number): number {
    const raw = span / 2;
    const magnitude = 10 ** Math.floor(Math.log10(raw));
    return [1, 2, 2.5, 5, 10].find(m => m * magnitude >= raw)! * magnitude;
}

/** Round tick values enclosing [lo, hi]; a flat line still gets a range. */
export function yTicks(lo: number, hi: number): number[] {
    const step = hi > lo ? niceStep(hi - lo) : 1;
    const first = Math.floor(lo / step);
    const last = Math.max(Math.ceil(hi / step), first + 1);
    return Array.from({ length: last - first + 1 }, (_, i) => Number(((first + i) * step).toFixed(10)));
}

/** Clock-aligned time labels in local time, at most four. */
export function xTicks(t0: number, t1: number, german: boolean): { left: string; label: string }[] {
    const hours = (t1 - t0) / HOUR;
    const step = [1, 2, 3, 6, 12, 24, 48].find(s => hours / s <= 4) ?? 48;
    const day = new Date(t0);
    const ticks = [];
    for (let h = 0; ; h += step) {
        // By the calendar, so the labels stay on the full hour across a clock change.
        const tick = new Date(day.getFullYear(), day.getMonth(), day.getDate(), h);
        if (tick.getTime() >= t1) {
            return ticks;
        }
        const x = (tick.getTime() - t0) / (t1 - t0);
        if (x >= 0.04 && x <= 0.96) {
            // keep labels clear of the plot edges
            const [d, m] = [tick.getDate(), tick.getMonth() + 1].map(n => String(n).padStart(2, '0'));
            ticks.push({ left: (x * 100).toFixed(2), label: step < 24 ? hhmm(tick) : german ? `${d}.${m}.` : `${m}-${d}` });
        }
    }
}

export const graph: Widget = {
    type: 'graph',
    template: 'widgets/graph.html',
    cacheTtl: 60,
    schema: {
        required: ['measurement'],
        properties: {
            measurement: { type: 'string', title: 'Data point (or its alias in the history)', format: 'iob-history' },
            title: { type: 'string', title: 'Title (empty = name of the data point)' },
            unit: { type: 'string', title: 'Unit (empty = unit of the data point)' },
            hours: { type: 'integer', title: 'Time span (hours)', default: 24, minimum: 1, maximum: MAX_HOURS },
            scale: { type: 'number', title: 'Multiply values by (e.g. 0.001 for W → kW)', default: 1 },
            decimals: { type: 'integer', title: 'Decimals', default: 1, minimum: 0, maximum: 3 },
        },
    },

    async fetch(cfg, { source }) {
        const id = text(cfg, 'measurement');
        const hours = Math.trunc(num(cfg, 'hours', 24, 1, MAX_HOURS));
        const scale = num(cfg, 'scale', 1);
        const decimals = Math.trunc(num(cfg, 'decimals', 1, 0, 3));
        const german = isGerman(cfg);

        const step = Math.max(Math.floor((hours * HOUR) / POINTS), MINUTE);
        const t1 = Date.now();
        const t0 = t1 - hours * HOUR;
        const start = Math.floor(t0 / step) * step;
        const [info, latest, points] = await Promise.all([
            source.info(id),
            source.last(id),
            source.history(id, start, t1, step),
        ]);
        if (!latest) {
            throw new WidgetError(`no data for ${id}`);
        }
        const stale = staleNote(latest.ts, german);
        // A reading that is still fresh counts up to now; a stale one ends where it was taken.
        const lineEnd = stale ? latest.ts : t1;
        const curve = hold(points, start, t1, step).map((val, i) => {
            const ts = start + i * step;
            return {
                x: Math.min(Math.max((ts + step / 2 - t0) / (t1 - t0), 0), 1),
                val: val === null || ts > lineEnd ? null : val * scale,
            };
        });
        const values = curve.flatMap(p => (p.val === null ? [] : [p.val]));
        if (!values.length) {
            throw new WidgetError(`no data for ${id} in the last ${hours} h`);
        }

        const ticks = yTicks(Math.min(...values), Math.max(...values));
        const [lo, hi] = [ticks[0]!, ticks.at(-1)!];
        const y = (v: number): string => (((hi - v) / (hi - lo)) * 100).toFixed(2); // percent from the top
        // Fewest decimals that show every tick exactly (0 / 2.5 / 5 needs one).
        let digits = 0;
        while (digits < 10 && ticks.some(t => Math.abs(Number(t.toFixed(digits)) - t) >= 1e-9)) {
            digits++;
        }
        const unit = cfg.unit || cfg.unit === 0 ? String(cfg.unit) : unitSuffix(scale === 1 ? info?.unit : '');
        return {
            title: text(cfg, 'title') || info?.name || id,
            now: fmt(latest.val * scale, decimals, german) + unit,
            stale,
            // One line per pair of neighbouring points; a gap in the data breaks the line.
            segments: curve.slice(1).flatMap((b, i) => {
                const a = curve[i]!;
                return a.val === null || b.val === null
                    ? []
                    : [{ x1: (a.x * 100).toFixed(2), y1: y(a.val), x2: (b.x * 100).toFixed(2), y2: y(b.val) }];
            }),
            y_ticks: ticks.map(t => ({ top: y(t), label: fmt(t, digits, german) })),
            x_ticks: xTicks(t0, t1, german),
        };
    },
};

/** " kW" but "°": a unit gets a space, a degree or percent sign does not. */
export function unitSuffix(unit: string | undefined): string {
    if (!unit) {
        return '';
    }
    return /^[°%]/.test(unit) ? unit : ` ${unit}`;
}
