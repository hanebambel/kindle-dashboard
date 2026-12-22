import { get } from './http.ts';
import { num, text, WidgetError, type Widget } from './types.ts';

export const grafana: Widget = {
    type: 'grafana',
    template: 'widgets/grafana.html',
    cacheTtl: 120,
    schema: {
        required: ['base_url', 'dashboard_uid', 'dashboard_slug', 'panel_id'],
        properties: {
            base_url: { type: 'string', title: 'Grafana base URL', default: 'http://localhost:3000' },
            dashboard_uid: { type: 'string', title: 'Dashboard UID' },
            dashboard_slug: { type: 'string', title: 'Dashboard slug' },
            panel_id: { type: 'integer', title: 'Panel ID' },
            width: { type: 'integer', title: 'Width (px)', default: 500 },
            height: { type: 'integer', title: 'Height (px)', default: 300 },
            token: { type: 'string', title: 'API token', format: 'password', default: '$grafana_token' },
        },
    },

    async fetch(cfg, { secret }) {
        const token = secret(text(cfg, 'token'));
        const path = [text(cfg, 'dashboard_uid'), text(cfg, 'dashboard_slug')].map(encodeURIComponent).join('/');
        let url: URL;
        try {
            url = new URL(`${text(cfg, 'base_url').replace(/\/+$/, '')}/render/d-solo/${path}`);
        } catch {
            throw new WidgetError(`grafana: invalid base URL ${text(cfg, 'base_url')}`);
        }
        url.search = new URLSearchParams({
            panelId: text(cfg, 'panel_id'),
            width: String(num(cfg, 'width', 500, 50, 4096)),
            height: String(num(cfg, 'height', 300, 50, 4096)),
            tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
        }).toString();
        // Grafana starts a headless Chromium for this; on a Pi that can take well over 10 s.
        const response = await get('grafana', url, 60_000, { Authorization: `Bearer ${token}` });
        const type = response.headers.get('content-type') ?? '';
        if (!type.startsWith('image/')) {
            throw new WidgetError('grafana: the answer is not an image (is the image renderer installed?)');
        }
        return { src: `data:${type};base64,${Buffer.from(await response.arrayBuffer()).toString('base64')}` };
    },
};
