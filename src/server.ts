import { createHash, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer as createHttpServer, type IncomingMessage, type Server } from 'node:http';
import { networkInterfaces } from 'node:os';
import { extname, join, sep } from 'node:path';
import { ASSETS, BACK_STRIP_HEIGHT, errorPng, Renderer, templates } from './render.ts';
import type { Source } from './source.ts';
import { Invalid, newDashboard, NotFound, type Dashboard, type Store, type Tile } from './store.ts';
import { BORDERS, DENSITIES, FONTS, PRESETS } from './theme.ts';
import { WIDGETS } from './widgets/index.ts';
import { coerceConfig, WidgetError } from './widgets/types.ts';

const MAX_BODY = 1024 * 1024;
const STATIC = join(ASSETS, 'static');
const MIME: Record<string, string> = {
    '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.ttf': 'font/ttf',
    '.woff2': 'font/woff2',
};

export interface Deps {
    store: Store;
    renderer: Renderer;
    source: Source;
    /** Lets browsers use the editor without going through the ioBroker admin; empty = not possible. */
    editorPassword: string;
    /** Language of the setup guide; the rest of the editor is English. */
    language: string;
    log: { warn(message: string): void; error(message: string): void };
}

class HttpError extends Error {
    readonly status: number;
    constructor(status: number, message: string) {
        super(message);
        this.status = status;
    }
}

interface Reply {
    status?: number;
    type: string;
    body: string | Buffer;
    headers?: Record<string, string>;
}
const json = (value: unknown): Reply => ({ type: 'application/json', body: JSON.stringify(value) });
const page = (body: string): Reply => ({ type: 'text/html; charset=utf-8', body });
const png = (body: Buffer): Reply => ({ type: 'image/png', body });

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req as AsyncIterable<Buffer>) {
        size += chunk.length;
        if (size <= MAX_BODY) {
            chunks.push(chunk);
        } // else read on without keeping it: answering halfway would break the connection
    }
    if (size > MAX_BODY) {
        throw new HttpError(413, 'request too large');
    }
    let value: unknown;
    try {
        value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
        throw new HttpError(400, 'the request is not valid JSON');
    }
    if (!isObject(value)) {
        throw new HttpError(400, 'expected a JSON object');
    }
    return value;
}

/**
 * The ioBroker admin passes the editor tab on to us and lets only administrators do so. Such a request comes
 * from this machine and names its prefix. A browser elsewhere in the network cannot fake the first part.
 */
function isFromAdmin(req: IncomingMessage): boolean {
    const { remoteAddress = '', localAddress } = req.socket;
    const sameMachine = /^(::ffff:)?127\.|^::1$/.test(remoteAddress) || remoteAddress === localAddress;
    return sameMachine && Boolean(req.headers['x-forwarded-prefix']);
}

const digest = (s: string): Buffer => createHash('sha256').update(s).digest();

function hasPassword(req: IncomingMessage, password: string): boolean {
    const [scheme, value = ''] = (req.headers.authorization ?? '').split(' ');
    const given = Buffer.from(value, 'base64').toString('utf8');
    return (
        scheme?.toLowerCase() === 'basic' &&
        given.includes(':') &&
        timingSafeEqual(digest(given.slice(given.indexOf(':') + 1)), digest(password))
    );
}

/** Where the Kindle finds this server. Through the admin we only see the local address, so look for the one in the LAN. */
function lanAddress(req: IncomingMessage): string | undefined {
    const own = req.socket.localAddress?.replace(/^::ffff:/, '') ?? '';
    if (/^\d+(\.\d+){3}$/.test(own) && !own.startsWith('127.')) {
        return own;
    }
    // ponytail: takes the first one; with several networks the user corrects the file, as the guide says
    return Object.values(networkInterfaces())
        .flat()
        .find(i => i?.family === 'IPv4' && !i.internal)?.address;
}

/** The settings file of the Kindle client; see kindle_client/config.example.conf. */
const kindleConf = (name: string, req: IncomingMessage): string => `# Belongs in the top folder of the Kindle drive, as kindledashboard.conf
server_url=http://${lanAddress(req) ?? 'IP-OF-IOBROKER'}:${req.socket.localPort}
dashboard=${name}
# With several Kindles: a different name on each
device_id=kindle
# Seconds between two refreshes
poll_interval=60
`;

/** The widget under a touch, or undefined. */
export function tileAt(dash: Dashboard, x: number, y: number): Tile | undefined {
    const col = x / (dash.size.w / dash.grid.cols);
    const row = y / (dash.size.h / dash.grid.rows);
    return dash.widgets.find(
        ({ pos }) => col >= pos.x && col < pos.x + pos.w && row >= pos.y && row < pos.y + pos.h,
    );
}

export function createServer({ store, renderer, source, editorPassword, language, log }: Deps): Server {
    /** Which widget a device looks at enlarged. Forgotten on restart. */
    const zoomed = new Map<string, string>();
    const viewKey = (dash: string, device: string): string => JSON.stringify([dash, device]);

    async function picture(name: string, device: string | null): Promise<Reply> {
        let dash: Dashboard;
        try {
            dash = store.load(name);
        } catch (e) {
            if (e instanceof Invalid && store.list().includes(name)) {
                return png(await errorPng(e.message)); // a broken file; say so on the Kindle
            }
            throw e;
        }
        const id = device ? zoomed.get(viewKey(name, device)) : undefined;
        // The widget may have been removed in the meantime; then it is the dashboard again.
        const tile = dash.widgets.find(w => w.id === id);
        if (device && id !== undefined && !tile) {
            zoomed.delete(viewKey(name, device));
        }
        try {
            return png(await renderer.png(dash, tile));
        } catch (e) {
            log.error(`rendering ${name} failed: ${(e as Error).stack ?? String(e)}`);
            return png(await errorPng(String(e), dash.size));
        }
    }

    async function tap(name: string, req: IncomingMessage): Promise<Reply> {
        const { device, x, y } = await readJson(req);
        if (typeof device !== 'string' || !device) {
            throw new HttpError(400, 'device required');
        }
        if (typeof x !== 'number' || typeof y !== 'number') {
            throw new HttpError(400, 'x and y must be numbers');
        }
        const dash = store.load(name);
        const key = viewKey(name, device);
        if (!zoomed.has(key)) {
            const tile = tileAt(dash, x, y);
            if (tile) {
                if (zoomed.size >= 1000) {
                    zoomed.clear(); // anybody in the network can invent device names
                }
                zoomed.set(key, tile.id);
            }
        } else if (y >= dash.size.h - BACK_STRIP_HEIGHT) {
            zoomed.delete(key);
        } // else: a tap into the enlarged widget just refreshes it
        return picture(name, device);
    }

    function editor(name: string | null, req: IncomingMessage): Reply {
        const dashboards = store.list();
        const selected = name !== null && dashboards.includes(name) ? name : dashboards[0];
        return page(
            templates.render('editor.html', {
                dashboards,
                selected,
                widget_types: [...WIDGETS.keys()].sort(),
                theme_presets: PRESETS,
                theme_fonts: Object.keys(FONTS),
                theme_borders: Object.keys(BORDERS),
                theme_densities: Object.keys(DENSITIES),
                language,
                port: req.socket.localPort,
                kindle_conf: selected && kindleConf(selected, req),
            }),
        );
    }

    function form(tile: Tile): Reply {
        const { properties, required = [] } = WIDGETS.get(tile.type)?.schema ?? { properties: {} };
        const values = Object.fromEntries(
            Object.entries(properties).map(([key, field]) => [key, tile.config[key] ?? field.default ?? '']),
        );
        const passwords = Object.keys(properties).filter(key => properties[key]!.format === 'password');
        return page(
            templates.render('_widget_form.html', {
                widget: tile,
                schema: { properties },
                required,
                values,
                hidden: passwords.filter(key => !String(values[key]).startsWith('$')),
                has_password: passwords.length > 0,
            }),
        );
    }

    /** Everything below api/. `path` holds the decoded parts after it. */
    async function api(req: IncomingMessage, path: string[], query: URLSearchParams): Promise<Reply | null> {
        const [area, name, part, id, extra] = path;
        const route = `${req.method} ${area}`;
        if (route === 'GET datapoints' && path.length === 1) {
            return json(await source.datapoints(query.get('q') ?? '', query.get('logged') === '1'));
        }
        if (area !== 'dashboards') {
            return null;
        }
        if (name === undefined) {
            if (req.method !== 'POST') {
                return null;
            }
            const wanted = String((await readJson(req)).name ?? '').trim();
            if (store.list().includes(wanted)) {
                throw new HttpError(409, `dashboard ${wanted} already exists`);
            }
            store.save(wanted, newDashboard(wanted));
            return json({ name: wanted });
        }
        const findTile = (dash: Dashboard): Tile => {
            const tile = dash.widgets.find(w => w.id === id);
            if (!tile) {
                throw new HttpError(404, `widget ${id} not found`);
            }
            return tile;
        };
        // Read the body first: from loading to saving nothing may come in between.
        const body = req.method === 'PUT' || req.method === 'PATCH' ? await readJson(req) : {};
        switch (`${req.method} ${[part, id === undefined ? '' : ':id', extra].filter(Boolean).join('/')}`) {
            case 'GET ':
                return json(store.load(name));
            case 'GET kindle.conf':
                store.load(name); // 404 if there is none
                return {
                    type: 'text/plain; charset=utf-8',
                    body: kindleConf(name, req),
                    headers: { 'Content-Disposition': 'attachment; filename="kindledashboard.conf"' },
                };
            case 'DELETE ':
                store.delete(name);
                return json({ deleted: name });
            case 'PATCH ': {
                const dash = store.load(name);
                if (Object.keys(body).some(key => key !== 'dither' && key !== 'lang')) {
                    throw new HttpError(400, "only 'dither' and 'lang' can be changed");
                }
                store.save(name, Object.assign(dash, body));
                return json({ saved: true, dither: dash.dither ?? 'fs', lang: dash.lang ?? 'en' });
            }
            case 'PUT layout': {
                const dash = store.load(name);
                dash.widgets = body.widgets as Tile[]; // checked by save()
                store.save(name, dash);
                return json({ saved: true });
            }
            case 'PATCH theme': {
                const dash = store.load(name);
                // null removes a setting, so the preset applies again.
                const merged = Object.entries({ ...dash.theme, ...body }).filter(([, value]) => value !== null);
                dash.theme = Object.fromEntries(merged);
                store.save(name, dash);
                return json({ saved: true, theme: dash.theme });
            }
            case 'GET widgets/:id/config-form':
                return form(findTile(store.load(name)));
            case 'PATCH widgets/:id': {
                const dash = store.load(name);
                const tile = findTile(dash);
                if (!isObject(body.config)) {
                    throw new HttpError(400, 'config must be an object');
                }
                tile.config = coerceConfig(WIDGETS.get(tile.type)?.schema ?? { properties: {} }, body.config);
                store.save(name, dash);
                return json({ saved: true, config: tile.config });
            }
        }
        return null;
    }

    async function staticFile(parts: string[]): Promise<Reply> {
        const path = join(STATIC, ...parts);
        const type = MIME[extname(path)];
        if (!path.startsWith(STATIC + sep) || !type) {
            throw new HttpError(404, 'not found');
        }
        try {
            return { type, body: await readFile(path), headers: { 'Cache-Control': 'no-cache' } };
        } catch {
            throw new HttpError(404, 'not found');
        }
    }

    async function handle(req: IncomingMessage): Promise<Reply> {
        const url = new URL(req.url ?? '/', 'http://x');
        let path: string[];
        try {
            path = url.pathname.split('/').slice(1).map(decodeURIComponent);
        } catch {
            throw new HttpError(400, 'malformed address');
        }
        const [area, ...rest] = path;
        const isGet = req.method === 'GET' || req.method === 'HEAD';

        // Open to the network: the Kindle has no way to log in.
        if (isGet && area === 'health') {
            return json({ status: 'ok' });
        }
        // For kindle_client/setup.sh: the first line tells it that this is us; text, because a shell cannot read JSON.
        if (isGet && area === 'dashboards' && !rest.length) {
            return { type: 'text/plain; charset=utf-8', body: ['kindledashboard', ...store.list(), ''].join('\n') };
        }
        if (isGet && area === 'dash' && rest.length === 1 && rest[0]!.endsWith('.png')) {
            const name = rest[0]!.slice(0, -4);
            return picture(name, url.searchParams.get('device'));
        }
        if (req.method === 'POST' && area === 'tap' && rest.length === 1) {
            return tap(rest[0]!, req);
        }
        if (isGet && area === 'static') {
            return staticFile(rest);
        }
        if (isGet && area === '') {
            return { status: 302, type: 'text/plain', body: '', headers: { Location: 'editor' } };
        }

        if (area === 'editor' || area === 'api' || area === 'preview') {
            if (!isFromAdmin(req) && !(editorPassword && hasPassword(req, editorPassword))) {
                if (editorPassword) {
                    return {
                        status: 401,
                        type: 'text/plain',
                        body: 'password required',
                        headers: { 'WWW-Authenticate': 'Basic realm="kindledashboard", charset="UTF-8"' },
                    };
                }
                throw new HttpError(
                    403,
                    'Open the editor in the ioBroker admin (tab "Kindle Dashboard"), or set an editor password in the instance settings.',
                );
            }
            // Other websites can make a browser send forms to us, but not JSON.
            if (!isGet && req.method !== 'DELETE' && !req.headers['content-type']?.startsWith('application/json')) {
                throw new HttpError(415, 'expected JSON');
            }
            if (isGet && area === 'editor' && !rest.length) {
                return editor(url.searchParams.get('name'), req);
            }
            if (isGet && area === 'preview' && rest.length === 1) {
                return page(await renderer.html(store.load(rest[0]!)));
            }
            const reply = area === 'api' ? await api(req, rest, url.searchParams) : null;
            if (reply) {
                return reply;
            }
        }
        throw new HttpError(404, 'not found');
    }

    function failure(req: IncomingMessage, e: unknown): Reply {
        const status =
            e instanceof HttpError
                ? e.status
                : e instanceof NotFound
                  ? 404
                  : e instanceof Invalid || e instanceof WidgetError
                    ? 400
                    : 500;
        if (status === 500) {
            log.error(`${req.method} ${req.url}: ${(e as Error).stack ?? String(e)}`);
        }
        return { ...json({ detail: (e as Error).message }), status };
    }

    return createHttpServer((req, res) => {
        handle(req)
            .catch((e: unknown) => failure(req, e))
            .then(({ status = 200, type, body, headers }) => {
                res.writeHead(status, {
                    'Content-Type': type,
                    'Content-Length': Buffer.byteLength(body),
                    'Cache-Control': 'no-store',
                    'X-Content-Type-Options': 'nosniff',
                    ...headers,
                });
                res.end(body);
            })
            .catch((e: unknown) => {
                log.warn(`answering ${req.url} failed: ${String(e)}`);
                res.destroy();
            });
    });
}
