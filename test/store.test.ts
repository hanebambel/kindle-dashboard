import './helpers.ts';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Invalid, newDashboard, NotFound, Store, type Dashboard } from '../src/store.ts';
import { resolveTheme, themeError } from '../src/theme.ts';
import { coerceConfig, WidgetError, type Schema } from '../src/widgets/types.ts';

const makeStore = () => new Store(mkdtempSync(join(tmpdir(), 'kd-')), t => t === 'clock');
const tile = (over: object = {}) => ({ id: 'a', type: 'clock', pos: { x: 0, y: 0, w: 4, h: 3 }, config: {}, ...over });
const dash = (over: object = {}) => ({ ...newDashboard('küche'), widgets: [tile()], ...over }) as Dashboard;

test('saves, lists, loads and deletes a dashboard', () => {
    const store = makeStore();
    store.save('küche', dash());
    assert.deepEqual(store.load('küche'), dash());
    writeFileSync(join(store.dir, 'not a dashboard.json'), '{}');
    assert.deepEqual(store.list(), ['küche']);
    store.delete('küche');
    assert.throws(() => store.load('küche'), NotFound);
    assert.throws(() => store.delete('küche'), NotFound);
});

test('never leaves its folder', () => {
    for (const name of ['../x', 'a/b', '', '.', 'a.b', 'x'.repeat(65)]) {
        assert.throws(() => makeStore().load(name), Invalid, name);
    }
});

test('refuses broken dashboards and keeps the saved one', () => {
    const store = makeStore();
    store.save('d', dash());
    const broken: [string, object][] = [
        ['duplicate id', { widgets: [tile(), tile()] }],
        ['unknown type', { widgets: [tile({ type: 'nope' })] }],
        ['outside the grid', { widgets: [tile({ pos: { x: 10, y: 0, w: 4, h: 3 } })] }],
        ['fractional position', { widgets: [tile({ pos: { x: 0.5, y: 0, w: 4, h: 3 } })] }],
        ['position missing', { widgets: [tile({ pos: {} })] }],
        ['config no object', { widgets: [tile({ config: [] })] }],
        ['widget no object', { widgets: [null] }],
        ['widgets no list', { widgets: {} }],
        ['dither', { dither: 'x' }],
        ['language', { lang: 'fr' }],
        ['theme', { theme: { preset: 'x' } }],
        ['huge image', { size: { w: 1e6, h: 1e6 } }],
        ['no grid', { grid: undefined }],
    ];
    for (const [what, over] of broken) {
        assert.throws(() => store.save('d', dash(over)), Invalid, what);
    }
    assert.deepEqual(store.load('d'), dash());
    assert.deepEqual(readdirSync(store.dir), ['d.json']);
});

test('theme: overrides win over the preset, null means preset', () => {
    assert.equal(themeError({ preset: 'editorial', font_scale: null, custom_font_url: 'https://x' }), null);
    const t = resolveTheme({ preset: 'editorial', border_style: 'thin', density: null });
    assert.deepEqual([t.font_scale, t.border, t.cell_padding], [1.1, '1px solid #000', '8px']);
    for (const bad of [[], 'x', { nope: 1 }, { font_scale: 3 }, { font_scale: '1' }, { density: 'constructor' }, { toString: 1 }]) {
        assert.ok(themeError(bad), JSON.stringify(bad));
    }
});

test('coerceConfig converts form values by the schema', () => {
    const schema: Schema = {
        required: ['id'],
        properties: {
            id: { type: 'string', title: 'ID' },
            n: { type: 'integer', title: 'N' },
            f: { type: 'number', title: 'F' },
            b: { type: 'boolean', title: 'B' },
        },
    };
    assert.deepEqual(coerceConfig(schema, { id: 5, n: ' 12 ', f: '0.5', b: 'on', x: '', extra: 1 }), {
        id: '5', n: 12, f: 0.5, b: true, extra: 1,
    });
    assert.throws(() => coerceConfig(schema, { id: 'a', n: '1.5' }), WidgetError);
    assert.throws(() => coerceConfig(schema, { id: 'a', f: 'abc' }), /F: expected number/);
    assert.throws(() => coerceConfig(schema, { n: 1 }), /missing required fields: id/);
});
