import { mock } from 'node:test';
import type { DataPoint, Point, Source } from '../src/source.ts';
import type { Env } from '../src/widgets/types.ts';

process.env.TZ = 'Europe/Berlin';

export function freeze(iso: string): number {
    const now = new Date(iso).getTime();
    mock.timers.reset();
    mock.timers.enable({ apis: ['Date'], now });
    return now;
}

/** An ioBroker with fixed readings: `readings[id]` holds every logged [ts, value]. */
export class FakeSource implements Source {
    readings: Record<string, [number, number][]> = {};
    states: Record<string, unknown> = {};
    objects: Record<string, DataPoint> = {};
    calls: string[] = [];

    async state(id: string) {
        return id in this.states ? { val: this.states[id], ts: Date.now() } : null;
    }
    async info(id: string) {
        return this.objects[id] ?? null;
    }
    async last(id: string) {
        const r = this.readings[id]?.at(-1);
        return r ? { ts: r[0], val: r[1] } : null;
    }
    /** Like the influxdb adapter: averages per interval, the previous one repeated, plus the raw value before. */
    async history(id: string, start: number, end: number, step: number): Promise<Point[]> {
        this.calls.push(id);
        const all = this.readings[id] ?? [];
        const out: Point[] = [];
        const before = all.filter(([ts]) => ts < start).at(-1);
        if (before) out.push({ ts: before[0], val: before[1] });
        let prev: number | null = null;
        for (let t = start; t < end; t += step) {
            const inside = all.filter(([ts]) => ts >= t && ts < t + step).map(([, v]) => v);
            if (inside.length) prev = inside.reduce((a, b) => a + b, 0) / inside.length;
            out.push({ ts: t, val: prev });
        }
        return out;
    }
    async datapoints(search: string) {
        return Object.values(this.objects).filter(o => `${o.id} ${o.name}`.toLowerCase().includes(search.toLowerCase()));
    }
}

export const envOf = (source: Source = new FakeSource()): Env => ({ source, secret: v => (v === '$known' ? 'geheim' : v) });
