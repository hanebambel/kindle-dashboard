import type { Source } from '../source.ts';

/** A widget could not get its data. Shown inside its tile; the other tiles stay. */
export class WidgetError extends Error {}

export type Config = Record<string, unknown>;
export type Lang = 'en' | 'de';

export interface Field {
    type: 'string' | 'integer' | 'number' | 'boolean';
    title: string;
    default?: string | number | boolean;
    /** iob-state: any data point. iob-history: a logged number. password: hidden unless it is a $reference. */
    format?: 'iob-state' | 'iob-history' | 'password';
    enum?: string[];
    enum_titles?: string[];
    minimum?: number;
    maximum?: number;
}

export interface Schema {
    required?: string[];
    properties: Record<string, Field>;
}

/** What widgets may use besides plain HTTP. */
export interface Env {
    source: Source;
    /** Resolves "$name" to a password from the instance settings; returns any other value unchanged. */
    secret(value: string): string;
}

export interface Widget {
    type: string;
    template: string;
    /** Seconds the fetched data may be reused; 0 = never. */
    cacheTtl: number;
    schema: Schema;
    /** Returns the template variables. */
    fetch(cfg: Config, env: Env): Promise<Record<string, unknown>>;
}

export const isGerman = (cfg: Config): boolean => cfg.lang === 'de';

/** A text setting, trimmed; '' if it is missing. */
export const text = (cfg: Config, key: string): string => String(cfg[key] ?? '').trim();

/** A number setting inside its bounds. Dashboard files can be edited by hand, so nothing is certain here. */
export function num(cfg: Config, key: string, fallback: number, min = -Infinity, max = Infinity): number {
    const raw = cfg[key];
    const value = raw === undefined || raw === null || raw === '' ? fallback : Number(raw);
    if (!Number.isFinite(value)) {
        throw new WidgetError(`${key}: expected a number, got ${JSON.stringify(raw)}`);
    }
    return Math.min(Math.max(value, min), max);
}

/** Fixed-point number, decimal comma in German; an en dash if missing. */
export function fmt(value: number | null | undefined, digits: number, german: boolean): string {
    if (value === null || value === undefined) {
        return '–';
    }
    const out = value.toFixed(digits);
    return german ? out.replace('.', ',') : out;
}

const TRUE = new Set(['true', 'on', '1', 'yes']);

/** Converts form values to the types of the schema. Empty values are dropped, so the default applies. */
export function coerceConfig(schema: Schema, raw: Config): Config {
    const out: Config = {};
    for (const [key, value] of Object.entries(raw)) {
        if (value === null || value === undefined || value === '') {
            continue;
        }
        const field = schema.properties[key];
        let result: unknown = value;
        if (field?.type === 'integer' || field?.type === 'number') {
            const n = typeof value === 'number' ? value : Number(String(value).trim());
            if (String(value).trim() === '' || !Number.isFinite(n) || (field.type === 'integer' && !Number.isInteger(n))) {
                throw new WidgetError(`${field.title}: expected ${field.type}, got ${JSON.stringify(value)}`);
            }
            result = n;
        } else if (field?.type === 'boolean') {
            result = typeof value === 'boolean' ? value : TRUE.has(String(value).trim().toLowerCase());
        } else if (field?.type === 'string') {
            result = String(value);
        }
        out[key] = result;
    }
    const missing = (schema.required ?? []).filter(key => !(key in out));
    if (missing.length) {
        throw new WidgetError(`missing required fields: ${missing.join(', ')}`);
    }
    return out;
}
