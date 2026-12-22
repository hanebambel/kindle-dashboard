import { unitSuffix } from './graph.ts';
import { isGerman, text, WidgetError, type Widget } from './types.ts';

/** Numbers as they are, without the noise of binary fractions (21.300000000000001). */
function show(val: unknown, german: boolean): string {
    if (val === null || val === undefined) {
        return '–';
    }
    if (typeof val === 'number') {
        const out = String(Number(val.toFixed(4)));
        return german ? out.replace('.', ',') : out;
    }
    if (typeof val === 'boolean') {
        return german ? (val ? 'an' : 'aus') : val ? 'on' : 'off';
    }
    return String(val);
}

export const iobroker: Widget = {
    type: 'iobroker',
    template: 'widgets/iobroker.html',
    cacheTtl: 30,
    schema: {
        required: ['state_id'],
        properties: {
            state_id: { type: 'string', title: 'Data point', format: 'iob-state' },
            label: { type: 'string', title: 'Label (empty = name of the data point)' },
            unit: { type: 'string', title: 'Unit (empty = unit of the data point)' },
        },
    },

    async fetch(cfg, { source }) {
        const id = text(cfg, 'state_id');
        const [state, info] = await Promise.all([source.state(id), source.info(id)]);
        if (!state) {
            throw new WidgetError(info ? `${id} has no value yet` : `no data point ${id}`);
        }
        return {
            value: show(state.val, isGerman(cfg)),
            label: text(cfg, 'label') || info?.name || id,
            unit: cfg.unit ? String(cfg.unit) : unitSuffix(info?.unit),
        };
    },
};
