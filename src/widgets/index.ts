import { calendar } from './calendar.ts';
import { clock } from './clock.ts';
import { grafana } from './grafana.ts';
import { graph } from './graph.ts';
import { heatpump, heatpumpWeek } from './heatpump.ts';
import { iobroker } from './iobroker.ts';
import type { Widget } from './types.ts';
import { daylight, weather } from './weather.ts';

export const WIDGETS = new Map<string, Widget>(
    [calendar, clock, daylight, grafana, graph, heatpump, heatpumpWeek, iobroker, weather].map(w => [w.type, w]),
);
