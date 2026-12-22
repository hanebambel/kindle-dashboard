import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { themeError, type Theme } from './theme.ts';
import type { Config, Lang } from './widgets/types.ts';

export class NotFound extends Error {}
export class Invalid extends Error {}

export interface Tile {
    id: string;
    type: string;
    pos: { x: number; y: number; w: number; h: number };
    config: Config;
}

export type Dither = 'fs' | 'gray16' | 'none';

export interface Dashboard {
    name: string;
    size: { w: number; h: number };
    grid: { cols: number; rows: number };
    dither?: Dither;
    lang?: Lang;
    theme?: Theme;
    widgets: Tile[];
}

/** Portrait Kindle Paperwhite. */
export const newDashboard = (name: string): Dashboard => ({
    name,
    size: { w: 758, h: 1024 },
    grid: { cols: 12, rows: 16 },
    dither: 'gray16',
    widgets: [],
});

const NAME = /^[\p{L}\p{N}_-]{1,64}$/u;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isSize = (v: unknown, max: number): v is number => Number.isInteger(v) && (v as number) > 0 && (v as number) <= max;

/** Dashboards as one JSON file each. */
export class Store {
    readonly dir: string;
    readonly isKnownType: (type: string) => boolean;

    constructor(dir: string, isKnownType: (type: string) => boolean) {
        this.dir = dir;
        this.isKnownType = isKnownType;
        mkdirSync(dir, { recursive: true });
    }

    private path(name: string): string {
        if (!NAME.test(name)) {
            throw new Invalid(`illegal dashboard name: ${JSON.stringify(name)}`);
        }
        return join(this.dir, `${name}.json`);
    }

    list(): string[] {
        return readdirSync(this.dir)
            .filter(file => file.endsWith('.json'))
            .map(file => file.slice(0, -5))
            .filter(name => NAME.test(name))
            .sort();
    }

    load(name: string): Dashboard {
        const path = this.path(name);
        if (!existsSync(path)) {
            throw new NotFound(`dashboard ${JSON.stringify(name)} not found`);
        }
        let dash: unknown;
        try {
            dash = JSON.parse(readFileSync(path, 'utf8'));
        } catch (e) {
            throw new Invalid(`${name}.json is not valid JSON: ${(e as Error).message}`);
        }
        this.validate(dash); // the file may have been edited or copied by hand
        return dash;
    }

    save(name: string, dash: Dashboard): void {
        this.validate(dash);
        const path = this.path(name);
        // Write next to the file, then rename: a crash never leaves half a dashboard.
        writeFileSync(`${path}.tmp`, JSON.stringify(dash, null, 2));
        renameSync(`${path}.tmp`, path);
    }

    delete(name: string): void {
        const path = this.path(name);
        if (!existsSync(path)) {
            throw new NotFound(`dashboard ${JSON.stringify(name)} not found`);
        }
        rmSync(path);
    }

    private validate(dash: unknown): asserts dash is Dashboard {
        if (!isObject(dash) || !isObject(dash.size) || !isObject(dash.grid) || typeof dash.name !== 'string') {
            throw new Invalid('a dashboard needs name, size, grid and widgets');
        }
        if (!isSize(dash.size.w, 4096) || !isSize(dash.size.h, 4096)) {
            throw new Invalid('size needs w and h between 1 and 4096');
        }
        const { cols, rows } = dash.grid;
        if (!isSize(cols, 100) || !isSize(rows, 100)) {
            throw new Invalid('grid needs cols and rows between 1 and 100');
        }
        if (!['fs', 'gray16', 'none'].includes((dash.dither ?? 'fs') as string)) {
            throw new Invalid('dither must be fs, gray16 or none');
        }
        if (!['en', 'de'].includes((dash.lang ?? 'en') as string)) {
            throw new Invalid('lang must be en or de');
        }
        const problem = themeError(dash.theme);
        if (problem) {
            throw new Invalid(`invalid theme: ${problem}`);
        }
        if (!Array.isArray(dash.widgets)) {
            throw new Invalid('widgets must be a list');
        }
        const seen = new Set<string>();
        for (const tile of dash.widgets as unknown[]) {
            if (!isObject(tile) || typeof tile.id !== 'string' || !isObject(tile.config) || !isObject(tile.pos)) {
                throw new Invalid('a widget needs id, type, pos and config');
            }
            if (typeof tile.type !== 'string' || !this.isKnownType(tile.type)) {
                throw new Invalid(`unknown widget type: ${JSON.stringify(tile.type)}`);
            }
            if (seen.has(tile.id)) {
                throw new Invalid(`duplicate widget id: ${JSON.stringify(tile.id)}`);
            }
            seen.add(tile.id);
            const { x, y, w, h } = tile.pos;
            if (![x, y, w, h].every(Number.isInteger)) {
                throw new Invalid(`widget ${tile.id}: pos needs integer x, y, w, h`);
            }
            const [px, py, pw, ph] = [x, y, w, h] as [number, number, number, number];
            if (px < 0 || py < 0 || pw < 1 || ph < 1 || px + pw > cols || py + ph > rows) {
                throw new Invalid(`widget ${tile.id}: position outside the ${cols}x${rows} grid`);
            }
        }
    }
}
