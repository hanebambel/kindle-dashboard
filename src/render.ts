import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';
import nunjucks from 'nunjucks';
import { render } from 'takumi-js';
import type { Dashboard, Dither, Tile } from './store.ts';
import { resolveTheme } from './theme.ts';
import { WIDGETS } from './widgets/index.ts';
import { WidgetError, type Config, type Env, type Lang } from './widgets/types.ts';

export const ASSETS = fileURLToPath(new URL('../assets/', import.meta.url));

/** Height of the strip at the bottom of the zoomed view that leads back. */
export const BACK_STRIP_HEIGHT = 80;
const ZOOM_FACTOR = 2.5; // font scale of a widget in the zoomed view
const BACK_LABELS = { en: 'back', de: 'zurück' };

export const templates = new nunjucks.Environment(new nunjucks.FileSystemLoader(`${ASSETS}templates`), {
    autoescape: true,
});

const font = (name: string, file: string, weight?: number) => ({
    name,
    data: readFileSync(`${ASSETS}static/fonts/${file}`),
    ...(weight && { weight }), // variable fonts carry their weights themselves
});
// Characters missing in a font are looked up in the others, so the last one supplies symbols and emoji.
const FONTS = [
    font('Inter', 'Inter-Regular.woff2', 400),
    font('Inter', 'Inter-SemiBold.woff2', 700),
    font('JetBrains Mono', 'JetBrainsMono-Regular.woff2', 400),
    font('JetBrains Mono', 'JetBrainsMono-SemiBold.woff2', 700),
    font('Source Serif 4', 'SourceSerif4-Regular.ttf'),
    font('Lora', 'Lora-Regular.ttf'),
    font('Noto Emoji', 'NotoEmoji.ttf'),
];

/** Grey values as an 8-bit greyscale PNG. `rows` holds a filter byte (0) before each line. */
function encodePng(rows: Buffer, width: number, height: number): Buffer {
    const chunk = (type: string, data: Buffer): Buffer => {
        const body = Buffer.concat([Buffer.from(type), data]);
        const [length, crc] = [Buffer.alloc(4), Buffer.alloc(4)];
        length.writeUInt32BE(data.length);
        crc.writeUInt32BE(crc32(body));
        return Buffer.concat([length, body, crc]);
    };
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width, 0);
    header.writeUInt32BE(height, 4);
    header[8] = 8; // bits per pixel; colour type 0 = greyscale
    return Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        chunk('IHDR', header),
        chunk('IDAT', deflateSync(rows)),
        chunk('IEND', Buffer.alloc(0)),
    ]);
}

/** Pixels on white as greyscale PNG. E-ink shows 16 greys, so reduce to them with Floyd–Steinberg dithering. */
export function toGrayPng(rgba: Uint8Array, width: number, height: number, dither: Dither): Buffer {
    const gray = new Float32Array(width * height);
    for (let i = 0; i < gray.length; i++) {
        const p = i * 4;
        const alpha = rgba[p + 3]! / 255;
        gray[i] = (0.299 * rgba[p]! + 0.587 * rgba[p + 1]! + 0.114 * rgba[p + 2]!) * alpha + 255 * (1 - alpha);
    }
    const step = { none: 1, gray16: 17, fs: 255 }[dither]; // distance between two greys
    const rows = Buffer.alloc((width + 1) * height);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const i = y * width + x;
            const value = Math.min(Math.max(Math.round(gray[i]! / step) * step, 0), 255);
            rows[y * (width + 1) + 1 + x] = value;
            if (dither === 'none') {
                continue;
            }
            const error = gray[i]! - value;
            if (x + 1 < width) {
                gray[i + 1]! += (error * 7) / 16;
            }
            if (y + 1 < height) {
                if (x > 0) {
                    gray[i + width - 1]! += (error * 3) / 16;
                }
                gray[i + width]! += (error * 5) / 16;
                if (x + 1 < width) {
                    gray[i + width + 1]! += error / 16;
                }
            }
        }
    }
    return encodePng(rows, width, height);
}

async function htmlToPng(html: string, { w, h }: Dashboard['size'], dither: Dither): Promise<Buffer> {
    // emoji: false = draw them from the fonts above instead of loading images from the internet.
    const rgba = await render(html, { width: w, height: h, format: 'raw', fonts: FONTS, emoji: false });
    return toGrayPng(rgba, w, h, dither);
}

/** A simple page with the error, so the Kindle shows what is wrong instead of an old picture. */
export async function errorPng(message: string, size = { w: 758, h: 1024 }): Promise<Buffer> {
    const html = nunjucks.renderString(
        `<div style="display:flex;flex-direction:column;width:100%;height:100%;padding:20px;box-sizing:border-box;
            background:#fff;color:#000;font-family:Inter;font-size:24px;overflow-wrap:anywhere">
            <div style="font-weight:700;margin-bottom:16px">⚠ render error</div><div>{{ message }}</div>
            <div style="margin-top:auto">{{ time }}</div></div>`,
        { message: message.slice(0, 500), time: new Date().toLocaleString('de-DE') },
    );
    try {
        return await htmlToPng(html, size, 'gray16');
    } catch {
        return toGrayPng(new Uint8Array(size.w * size.h * 4), size.w, size.h, 'none'); // blank page
    }
}

export class Renderer {
    private readonly env: Env;
    // ponytail: never emptied, but holds one entry per widget setting; a restart clears it.
    private readonly cache = new Map<string, { until: number; ctx: Record<string, unknown> }>();

    constructor(env: Env) {
        this.env = env;
    }

    /** HTML of one widget. Throws if it has no data. */
    private async body(tile: Tile, lang: Lang): Promise<string> {
        const widget = WIDGETS.get(tile.type);
        if (!widget) {
            throw new WidgetError(`unknown widget type: ${tile.type}`);
        }
        const { properties, required = [] } = widget.schema;
        // The defaults apply here too, not only in the editor's form: a widget may never have been opened there.
        const cfg: Config = {};
        for (const [key, field] of Object.entries(properties)) {
            if (field.default !== undefined) {
                cfg[key] = field.default;
            }
        }
        Object.assign(cfg, tile.config, { lang });
        const missing = required.filter(key => (cfg[key] ?? '') === '').map(key => properties[key]!.title);
        if (missing.length) {
            throw new WidgetError(`not configured: ${missing.join(', ')}`);
        }
        const key = JSON.stringify([tile.type, cfg]);
        const hit = this.cache.get(key);
        let ctx = hit && hit.until > performance.now() ? hit.ctx : null;
        if (!ctx) {
            ctx = await widget.fetch(cfg, this.env);
            if (widget.cacheTtl) {
                this.cache.set(key, { until: performance.now() + widget.cacheTtl * 1000, ctx });
            }
        }
        return templates.render(widget.template, ctx);
    }

    /** Errors stay inside the widget, so a bad one never takes the others along. */
    private async item(tile: Tile, lang: Lang): Promise<{ pos: Tile['pos']; body: string; error: string | null }> {
        try {
            return { pos: tile.pos, body: await this.body(tile, lang), error: null };
        } catch (e) {
            return { pos: tile.pos, body: '', error: (e as Error).message || String(e) };
        }
    }

    async html(dash: Dashboard): Promise<string> {
        return templates.render('dashboard.html', {
            width: dash.size.w,
            height: dash.size.h,
            cols: dash.grid.cols,
            rows: dash.grid.rows,
            items: await Promise.all(dash.widgets.map(tile => this.item(tile, dash.lang ?? 'en'))),
            theme: resolveTheme(dash.theme),
        });
    }

    async zoomHtml(dash: Dashboard, tile: Tile): Promise<string> {
        const lang = dash.lang ?? 'en';
        const { body, error } = await this.item(tile, lang);
        return templates.render('zoom.html', {
            width: dash.size.w,
            height: dash.size.h,
            body_h: dash.size.h - BACK_STRIP_HEIGHT,
            strip_h: BACK_STRIP_HEIGHT,
            body,
            error,
            zoom_factor: ZOOM_FACTOR,
            back_label: BACK_LABELS[lang],
            theme: resolveTheme(dash.theme),
        });
    }

    /** The dashboard as PNG, or one of its widgets enlarged. */
    async png(dash: Dashboard, zoomed?: Tile): Promise<Buffer> {
        const html = zoomed ? await this.zoomHtml(dash, zoomed) : await this.html(dash);
        return htmlToPng(html, dash.size, dash.dither ?? 'fs');
    }
}
