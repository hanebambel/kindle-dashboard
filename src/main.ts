import type { Server } from 'node:http';
import { join } from 'node:path';
import * as utils from '@iobroker/adapter-core';
import { Renderer } from './render.ts';
import { createServer } from './server.ts';
import { MINUTE, type DataPoint, type Point, type Source } from './source.ts';
import { Store } from './store.ts';
import { WIDGETS } from './widgets/index.ts';
import { WidgetError } from './widgets/types.ts';

declare global {
    // eslint-disable-next-line @typescript-eslint/no-namespace
    namespace ioBroker {
        /** Settings of the instance; see admin/jsonConfig.json. */
        interface AdapterConfig {
            port: number;
            bind: string;
            historyInstance: string;
            editorPassword: string;
            grafanaToken: string;
            icloudPassword: string;
        }
    }
}

const HISTORY_TIMEOUT = 10_000;
const MAX_SUGGESTIONS = 50;

const asNumber = (val: unknown): number | null =>
    typeof val === 'number' && Number.isFinite(val) ? val : typeof val === 'boolean' ? Number(val) : null;

class IoBrokerSource implements Source {
    private readonly adapter: ioBroker.Adapter;
    private readonly language: ioBroker.Languages;
    private readonly historyInstance: string;
    private points: { until: number; all: (DataPoint & { search: string; loggedNumber: boolean })[] } | null = null;

    constructor(adapter: ioBroker.Adapter, language: ioBroker.Languages, historyInstance: string) {
        this.adapter = adapter;
        this.language = language;
        this.historyInstance = historyInstance;
    }

    async state(id: string): Promise<{ val: unknown; ts: number } | null> {
        return (await this.adapter.getForeignStateAsync(id)) ?? null;
    }

    async info(id: string): Promise<DataPoint | null> {
        const obj = await this.adapter.getForeignObjectAsync(id);
        return obj?.type === 'state' ? this.describe(id, obj.common) : null;
    }

    private describe(id: string, common: Partial<ioBroker.StateCommon> | undefined): DataPoint {
        const name = common?.name;
        return {
            id,
            name: (typeof name === 'object' ? name[this.language] || name.en : name) || id,
            unit: common?.unit ?? '',
        };
    }

    private async ask(id: string, options: ioBroker.GetHistoryOptions): Promise<Point[]> {
        if (!this.historyInstance) {
            throw new WidgetError('no history instance: choose one in the adapter settings');
        }
        let answer: { result?: { ts: number; val: unknown }[]; error?: unknown } | undefined;
        try {
            answer = (await this.adapter.sendToAsync(
                this.historyInstance,
                'getHistory',
                { id, options },
                { timeout: HISTORY_TIMEOUT },
            )) as typeof answer;
        } catch (e) {
            throw new WidgetError(`no answer from ${this.historyInstance}: ${(e as Error).message}`);
        }
        if (answer?.error || !Array.isArray(answer?.result)) {
            throw new WidgetError(`${this.historyInstance}: ${String(answer?.error ?? 'unexpected answer')}`);
        }
        return answer.result.map(({ ts, val }) => ({ ts, val: asNumber(val) }));
    }

    history(id: string, start: number, end: number, step: number): Promise<Point[]> {
        const count = Math.ceil((end - start) / step);
        // The adapters add some intervals at both ends, and cut the answer at 2000 values unless told otherwise.
        return this.ask(id, { start, end, step, count, limit: count + 10, aggregate: 'average' });
    }

    async last(id: string): Promise<{ ts: number; val: number } | null> {
        const state = await this.state(id);
        const current = asNumber(state?.val);
        if (state && current !== null) {
            return { ts: state.ts, val: current };
        }
        // Not a data point: an alias that exists only in the history.
        const points = await this.ask(id, {
            end: Date.now() + MINUTE,
            count: 1,
            limit: 1,
            aggregate: 'none',
            returnNewestEntries: true,
            removeBorderValues: true,
        });
        const newest = points.filter(p => p.val !== null).sort((a, b) => b.ts - a.ts)[0];
        return newest ? { ts: newest.ts, val: newest.val! } : null;
    }

    async datapoints(search: string, loggedNumbersOnly: boolean): Promise<DataPoint[]> {
        if (!this.points || this.points.until < Date.now()) {
            const { rows } = await this.adapter.getObjectViewAsync('system', 'state', { startkey: '', endkey: '\u9999' });
            const all = rows.flatMap(({ id, value }) => {
                const common = value?.common as ioBroker.StateCommon | undefined;
                if (!common) {
                    return [];
                }
                const point = this.describe(id, common);
                const logging = common.custom?.[this.historyInstance] as { enabled?: boolean; aliasId?: string } | undefined;
                return {
                    ...point,
                    ...(logging?.enabled && logging.aliasId && { alias: logging.aliasId }),
                    search: `${id} ${point.name} ${logging?.aliasId ?? ''}`.toLowerCase(),
                    loggedNumber: Boolean(logging?.enabled) && ['number', 'mixed', undefined].includes(common.type),
                };
            });
            this.points = { until: Date.now() + MINUTE, all };
        }
        const words = search.toLowerCase().split(/\s+/).filter(Boolean);
        return this.points.all
            .filter(p => (!loggedNumbersOnly || p.loggedNumber) && words.every(word => p.search.includes(word)))
            .slice(0, loggedNumbersOnly ? undefined : MAX_SUGGESTIONS) // the editor lists every logged number
            .map(({ id, name, unit, alias }) => ({ id, name, unit, ...(alias && { alias }) }));
    }
}

class KindleDashboard extends utils.Adapter {
    private server: Server | undefined;

    constructor() {
        super({ name: 'kindledashboard' });
        this.on('ready', () => this.onReady());
        this.on('unload', callback => this.onUnload(callback));
    }

    private async onReady(): Promise<void> {
        const { port, bind, historyInstance, editorPassword, grafanaToken, icloudPassword } = this.config;
        const system = (await this.getForeignObjectAsync('system.config'))?.common;
        const history = historyInstance || system?.defaultHistory || '';
        if (!history) {
            this.log.warn('No history instance chosen and none set in the system settings: charts will stay empty.');
        }

        const passwords: Record<string, string> = { $grafana_token: grafanaToken, $icloud_app_password: icloudPassword };
        const secret = (value: string): string => {
            if (!value.startsWith('$')) {
                return value;
            }
            const found = Object.hasOwn(passwords, value) ? passwords[value] : '';
            if (!found) {
                throw new WidgetError(`${value} is not set in the adapter settings`);
            }
            return found;
        };

        const language = system?.language ?? 'en';
        const source = new IoBrokerSource(this, language, history);
        const dir = join(utils.getAbsoluteInstanceDataDir(this), 'dashboards');
        const store = new Store(dir, type => WIDGETS.has(type));
        this.server = createServer({
            store,
            source,
            renderer: new Renderer({ source, secret }),
            editorPassword,
            language,
            log: this.log,
        });
        this.server.on('error', (e: NodeJS.ErrnoException) => {
            const reason = e.code === 'EADDRINUSE' ? `port ${port} is already in use` : e.message;
            this.log.error(`Cannot start the web server: ${reason}. Change the port in the settings.`);
            this.terminate('no web server', utils.EXIT_CODES.ADAPTER_REQUESTED_TERMINATION);
        });
        this.server.listen(port, bind || '0.0.0.0', () => {
            this.log.info(`Listening on ${bind || '0.0.0.0'}:${port}, history from ${history || '-'}, dashboards in ${dir}`);
        });
    }

    private onUnload(callback: () => void): void {
        if (!this.server?.listening) {
            callback();
            return;
        }
        this.server.close(() => callback());
        this.server.closeAllConnections();
    }
}

new KindleDashboard();
