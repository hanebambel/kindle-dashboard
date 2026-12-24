---
name: create-widget
description: Use when the user asks to add a new widget type to the Kindle dashboard. Triggers on phrases like "add a new widget", "create a [name] widget", "I want a widget that shows X", or "/create-widget". Generates the widget module, template, registration, and tests following the project's Widget interface.
---

# Create Widget

Add a new widget type to the ioBroker adapter. Each widget consists of:

1. A module `src/widgets/<name>.ts` exporting one `Widget` object (interface: `src/widgets/types.ts`)
2. Its entry in the `WIDGETS` list in `src/widgets/index.ts`
3. A Nunjucks partial `assets/templates/widgets/<name>.html`
4. CSS under `.widget-<name>` in `assets/templates/_widgets.css`
5. Tests in `test/web-widgets.test.ts` (data from the web) or `test/data-widgets.test.ts` (data from ioBroker)
6. A line under "Widgets" in `README.md`

## Gather Requirements

Ask the user, one at a time, what the request leaves open:

1. **Name** in snake_case, unique in `WIDGETS` (e.g. `stocks`, `air_quality`).
2. **Data source:** ioBroker data points, or a web address or library.
3. **Settings per tile:** name, type (`string`/`integer`/`number`/`boolean`), required or default.
4. **Credentials**, if the source needs any.
5. **What the tile shows** and roughly how it is laid out.

## Constraints

- **ioBroker data** comes through `env.source` (`state`, `info`, `last`, `history`), never from a database directly. Give the
  field `format: 'iob-state'` (any data point) or `'iob-history'` (a logged number), so the editor offers a selection.
- **HTTP** goes through `get` / `getJson` from `src/widgets/http.ts`; they have a timeout and turn failures into `WidgetError`.
- **Errors:** throw `WidgetError` with a message the user can act on. It appears inside the tile; the other tiles stay.
- **Credentials:** mark the field `format: 'password'` with a default like `'$grafana_token'` and resolve it with
  `env.secret(...)`. A new `$name` also needs an instance setting: `native`, `encryptedNative` and `protectedNative` in
  `io-package.json`, a field in `admin/jsonConfig.json`, `AdapterConfig` and `passwords` in `src/main.ts`.
- **Settings are not trustworthy,** because dashboard files can be edited by hand. Read them with `text()` and `num()`.
- **Language:** `isGerman(cfg)` decides between German and English for every text and number (`fmt()`). English is the default.
- **No JavaScript in the template.** The renderer (Takumi) lays out static HTML and CSS only. Inline images as data URIs.
  Not every CSS feature is supported, so look at the rendered picture.
- **Font sizes** as `calc(<px> * var(--font-scale))`; the enlarged view scales them.
- **Black and white:** the Kindle has 16 greys, and one shading mode is pure black/white. Do not rely on light greys.
- **No new dependency** if a few lines or an installed one do it.

## Module

```ts
import { getJson } from './http.ts';
import { fmt, isGerman, text, WidgetError, type Widget } from './types.ts';

export const example: Widget = {
    type: 'example',
    template: 'widgets/example.html',
    cacheTtl: 300, // seconds the fetched data may be reused; 0 = never
    schema: {
        required: ['symbol'],
        properties: {
            symbol: { type: 'string', title: 'Symbol' },
        },
    },

    async fetch(cfg, _env) {
        const url = new URL('https://api.example.com/quote');
        url.searchParams.set('symbol', text(cfg, 'symbol'));
        const { price } = await getJson<{ price?: number }>('example', url);
        if (typeof price !== 'number') {
            throw new WidgetError(`example: no price for ${text(cfg, 'symbol')}`);
        }
        return { price: fmt(price, 2, isGerman(cfg)) }; // the variables of the template
    },
};
```

## Workflow

1. Read `src/widgets/iobroker.ts` (ioBroker data) or `src/widgets/grafana.ts` (web and credentials), and the matching test file.
2. Write the test first: the normal case, German output, and each failure. Tests make no real requests: `web(...)` in
   `test/web-widgets.test.ts` answers them, `FakeSource` in `test/helpers.ts` stands in for ioBroker.
3. Write module, registration, template and CSS. Optionally add an icon to `ICONS` in `assets/templates/editor.html`.
4. Run `npm run check` and `npm test`.
5. Render a dashboard with the new tile and look at the picture, both in the dashboard and enlarged.
6. Add the README line and commit as `feat: <name> widget`.

## When NOT to use this skill

- To change an existing widget: edit it directly.
- For features that are not widgets, such as a new route.
