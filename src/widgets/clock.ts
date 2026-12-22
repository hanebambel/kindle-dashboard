import { isGerman, text, type Widget } from './types.ts';

const two = (n: number): string => String(n).padStart(2, '0');

export const clock: Widget = {
    type: 'clock',
    template: 'widgets/clock.html',
    cacheTtl: 0,
    schema: { properties: { format: { type: 'string', title: 'Time format', default: 'HH:mm' } } },

    async fetch(cfg) {
        const now = new Date();
        return {
            time: (text(cfg, 'format') || 'HH:mm')
                .replace('HH', two(now.getHours()))
                .replace('mm', two(now.getMinutes()))
                .replace('ss', two(now.getSeconds())),
            date: isGerman(cfg)
                ? new Intl.DateTimeFormat('de-DE', { weekday: 'long', day: 'numeric', month: 'long' }).format(now)
                : `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`,
        };
    },
};
