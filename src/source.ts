/** What the widgets read from ioBroker, and the arithmetic on it. */

export interface Point {
    ts: number;
    val: number | null;
}

export interface DataPoint {
    id: string;
    name: string;
    unit: string;
    /** Name it is logged under (the measurement in InfluxDB), if that is not its id. */
    alias?: string;
}

export interface Source {
    /** Current value of a data point; null if there is none. */
    state(id: string): Promise<{ val: unknown; ts: number } | null>;
    /** Name and unit of a data point; null if there is no such object. */
    info(id: string): Promise<DataPoint | null>;
    /**
     * Averages per interval of `step` ms between two instants, from the history adapter. `id` is a data
     * point or the alias it is logged under. May also hold values just outside the range.
     */
    history(id: string, start: number, end: number, step: number): Promise<Point[]>;
    /** Latest reading of a data point or alias; null if there is none. */
    last(id: string): Promise<{ ts: number; val: number } | null>;
    /** Data points whose id, name or alias contains all words of `search`: all logged numbers, or some of any kind. */
    datapoints(search: string, loggedNumbersOnly: boolean): Promise<DataPoint[]>;
}

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;

/** ioBroker logs on change, so a value can rightly be minutes old. Older than this, the tile says so. */
export const STALE_AFTER = HOUR;

const two = (n: number): string => String(n).padStart(2, '0');

export const hhmm = (d: Date): string => `${two(d.getHours())}:${two(d.getMinutes())}`;

/** "Stand 16.12. 13:30" if the newest reading is older than STALE_AFTER, else null. */
export function staleNote(newest: number, german: boolean): string | null {
    if (Date.now() - newest <= STALE_AFTER) {
        return null;
    }
    const d = new Date(newest);
    return `${german ? 'Stand' : 'as of'} ${two(d.getDate())}.${two(d.getMonth() + 1)}. ${hhmm(d)}`;
}

/** Local midnight that began the day `daysAgo` days back. By the calendar, so a day can have 23 or 25 hours. */
export function midnight(daysAgo = 0): number {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo).getTime();
}

/**
 * One value per `step` from `start` (a multiple of `step`) to `end`. A logged value holds until the next
 * one, also the last one from before `start`. But if the whole range has no reading, all stay null: a
 * sensor that died days ago must not go on forever.
 */
export function hold(points: Point[], start: number, end: number, step: number): (number | null)[] {
    const out: (number | null)[] = new Array(Math.ceil((end - start) / step)).fill(null);
    let before: number | null = null;
    let any = false;
    for (const { ts, val } of [...points].sort((a, b) => a.ts - b.ts)) {
        if (val === null || typeof val !== 'number' || ts >= end) {
            continue;
        }
        if (ts < start) {
            before = val;
        } else {
            out[Math.floor((ts - start) / step)] = val;
            any = true;
        }
    }
    if (!any) {
        return out;
    }
    let current = before;
    return out.map(val => (current = val ?? current));
}

/** Energy of days that are over never changes, so each is read once. Keyed by data point and day. */
const finishedDays = new Map<string, number>();
export const forgetFinishedDays = (): void => finishedDays.clear();

/**
 * Energy between two instants in Wh from an electrical power in W: the average of each minute, added up.
 * Integrating the raw readings would draw a ramp across every pause and overstate the result.
 * Null if nothing was logged in that time.
 */
export async function energyWh(source: Source, id: string, start: number, end: number): Promise<number | null> {
    const key = `${id}|${start}|${end}`;
    const known = finishedDays.get(key);
    if (known !== undefined) {
        return known;
    }
    const minutes = hold(await source.history(id, start, end, MINUTE), start, end, MINUTE);
    if (minutes.every(w => w === null)) {
        return null;
    }
    // The last minute of a running day has only partly passed.
    const wattMs = minutes.reduce<number>((sum, w, i) => sum + (w ?? 0) * Math.min(MINUTE, end - start - i * MINUTE), 0);
    const wh = wattMs / HOUR;
    // Some minutes' grace: the history adapter may still be writing the last readings of the day.
    if (end < Date.now() - 10 * MINUTE) {
        if (finishedDays.size > 500) {
            finishedDays.clear();
        }
        finishedDays.set(key, wh);
    }
    return wh;
}
