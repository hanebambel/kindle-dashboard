import { readFileSync } from 'node:fs';
import { getJson } from './http.ts';
import { weekday } from './labels.ts';
import { isGerman, num, text, WidgetError, type Config, type Field, type Widget } from './types.ts';

/** WMO weather code: English label, German label, icon. */
const CODES: Record<number, [string, string, string]> = {
    0: ['Clear', 'Klar', 'sun'],
    1: ['Mainly clear', 'Überwiegend klar', 'sun'],
    2: ['Partly cloudy', 'Teils bewölkt', 'cloud-sun'],
    3: ['Overcast', 'Bedeckt', 'cloud'],
    45: ['Fog', 'Nebel', 'cloud-fog'],
    48: ['Rime fog', 'Reifnebel', 'cloud-fog'],
    51: ['Light drizzle', 'Leichter Nieselregen', 'cloud-drizzle'],
    53: ['Drizzle', 'Nieselregen', 'cloud-drizzle'],
    55: ['Heavy drizzle', 'Starker Nieselregen', 'cloud-drizzle'],
    56: ['Freezing drizzle', 'Gefrierender Nieselregen', 'cloud-drizzle'],
    57: ['Heavy freezing drizzle', 'Starker gefrierender Nieselregen', 'cloud-drizzle'],
    61: ['Light rain', 'Leichter Regen', 'cloud-rain'],
    63: ['Rain', 'Regen', 'cloud-rain'],
    65: ['Heavy rain', 'Starker Regen', 'cloud-rain'],
    66: ['Freezing rain', 'Gefrierender Regen', 'cloud-rain'],
    67: ['Heavy freezing rain', 'Starker gefrierender Regen', 'cloud-rain'],
    71: ['Light snow', 'Leichter Schneefall', 'cloud-snow'],
    73: ['Snow', 'Schneefall', 'cloud-snow'],
    75: ['Heavy snow', 'Starker Schneefall', 'cloud-snow'],
    77: ['Snow grains', 'Schneegriesel', 'cloud-snow'],
    80: ['Showers', 'Schauer', 'cloud-rain-wind'],
    81: ['Heavy showers', 'Starke Schauer', 'cloud-rain-wind'],
    82: ['Violent showers', 'Heftige Schauer', 'cloud-rain-wind'],
    85: ['Snow showers', 'Schneeschauer', 'cloud-snow'],
    86: ['Heavy snow showers', 'Starke Schneeschauer', 'cloud-snow'],
    95: ['Thunderstorm', 'Gewitter', 'cloud-lightning'],
    96: ['Thunderstorm with hail', 'Gewitter mit Hagel', 'cloud-lightning'],
    99: ['Thunderstorm with heavy hail', 'Gewitter mit starkem Hagel', 'cloud-lightning'],
};

const label = (code: number, german: boolean): string => CODES[code]?.[german ? 1 : 0] ?? '?';

const icons = new Map<string, string>();
function iconSvg(code: number): string {
    const name = CODES[code]?.[2] ?? 'cloud';
    let svg = icons.get(name);
    if (svg === undefined) {
        svg = readFileSync(new URL(`../../assets/static/icons/weather/${name}.svg`, import.meta.url), 'utf8');
        icons.set(name, svg);
    }
    return svg;
}

/** Weekday of a calendar date like '2026-12-21', whatever the time zone. */
const weekdayOf = (iso: string, german: boolean): string => weekday(new Date(`${iso}T00:00Z`).getUTCDay(), german);

/** '2026-12-20' -> '12-20', or 'So 20.' in German (short enough not to wrap when zoomed). */
const dayLabel = (iso: string, german: boolean): string =>
    german ? `${weekdayOf(iso, true)} ${Number(iso.slice(8))}.` : iso.slice(5);

/** A day length in seconds as hours and minutes. Both tiles use it, so they agree on today. */
function hoursMinutes(seconds: number): [number, string] {
    const minutes = Math.round(seconds / 60);
    return [Math.floor(minutes / 60), String(minutes % 60).padStart(2, '0')];
}

type Maybe<T> = T | null | undefined;
const LOCAL_TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d$/;

/**
 * Sunrise and sunset, given as local time of the place ('2026-12-21T08:01'). Null if there is no such
 * pair: fields missing, or the sun does not rise or set that day (the API then sends 00:00 for both).
 */
function sunTimes(up: Maybe<string>, down: Maybe<string>): [string, string] | null {
    return up && down && LOCAL_TIME.test(up) && LOCAL_TIME.test(down) && up < down ? [up.slice(11), down.slice(11)] : null;
}

const SUN_LABELS = {
    en: { sunrise_label: 'Sunrise', sunset_label: 'Sunset', length_label: 'Day length' },
    // Short words: the block must fit beside the longest weather label in a full-width tile.
    de: { sunrise_label: 'Aufgang', sunset_label: 'Untergang', length_label: 'Tageslänge' },
};

function sunToday(daily: Daily, german: boolean): Record<string, string> | null {
    const times = sunTimes(daily.sunrise?.[0], daily.sunset?.[0]);
    if (!times) {
        return null;
    }
    const minuteOfDay = (t: string): number => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
    const seconds = daily.daylight_duration?.[0] ?? (minuteOfDay(times[1]) - minuteOfDay(times[0])) * 60;
    const [h, m] = hoursMinutes(seconds);
    return { sunrise: times[0], sunset: times[1], length: `${h} h ${m} min`, ...SUN_LABELS[german ? 'de' : 'en'] };
}

const places = new Map<string, [number, number]>();
export const forgetPlaces = (): void => places.clear();

/** Coordinates of the tile: the town name if there is one, else latitude and longitude. */
async function coordinates(cfg: Config): Promise<[number, number]> {
    const name = text(cfg, 'location');
    if (!name) {
        if (text(cfg, 'lat') === '' || text(cfg, 'lon') === '') {
            throw new WidgetError('location or latitude/longitude required');
        }
        return [num(cfg, 'lat', 0), num(cfg, 'lon', 0)];
    }
    const known = places.get(name.toLowerCase());
    if (known) {
        return known;
    }
    const query = new URLSearchParams({ name, count: '1', language: 'en', format: 'json' });
    const found = await getJson<{ results?: { latitude: number; longitude: number }[] }>(
        'town search',
        `https://geocoding-api.open-meteo.com/v1/search?${query}`,
    );
    const top = found.results?.[0];
    if (!top) {
        throw new WidgetError(`could not find the town ${name}`);
    }
    places.set(name.toLowerCase(), [top.latitude, top.longitude]);
    return [top.latitude, top.longitude];
}

interface Daily {
    time: string[];
    temperature_2m_max: number[];
    temperature_2m_min: number[];
    weather_code: number[];
    sunrise?: Maybe<string>[];
    sunset?: Maybe<string>[];
    daylight_duration?: Maybe<number>[];
}
interface Forecast {
    current: { temperature_2m: number; weather_code: number };
    daily: Daily;
}

async function forecast(cfg: Config, params: Record<string, string>): Promise<Forecast> {
    const [latitude, longitude] = (await coordinates(cfg)).map(String) as [string, string];
    // "timezone: auto" gives the days and times of the place; index 0 is today there.
    const query = new URLSearchParams({ latitude, longitude, timezone: 'auto', ...params });
    const data = await getJson<Forecast>('weather', `https://api.open-meteo.com/v1/forecast?${query}`);
    if (!Array.isArray(data.daily?.time)) {
        throw new WidgetError('weather: no forecast in the answer');
    }
    return data;
}

const PLACE: Record<string, Field> = {
    location: { type: 'string', title: 'Location (town name)' },
    lat: { type: 'number', title: 'Latitude' },
    lon: { type: 'number', title: 'Longitude' },
};

export const weather: Widget = {
    type: 'weather',
    template: 'widgets/weather.html',
    cacheTtl: 600,
    schema: {
        properties: {
            ...PLACE,
            // For a place the town search does not know: give its coordinates and name it here.
            place: { type: 'string', title: 'Name shown in the tile (default: the town name)' },
            days: { type: 'integer', title: 'Forecast days', default: 3, minimum: 1, maximum: 7 },
        },
    },

    async fetch(cfg) {
        const german = isGerman(cfg);
        const { current, daily } = await forecast(cfg, {
            current: 'temperature_2m,weather_code',
            daily: 'temperature_2m_max,temperature_2m_min,weather_code,sunrise,sunset,daylight_duration',
            forecast_days: String(Math.trunc(num(cfg, 'days', 3, 1, 7))),
        });
        return {
            // As typed in the settings, never the spelling of the town search ("Munich").
            place: text(cfg, 'place') || text(cfg, 'location') || null,
            current_temp: temperature(current.temperature_2m),
            current_label: label(current.weather_code, german),
            current_icon_svg: iconSvg(current.weather_code),
            sun: sunToday(daily, german),
            forecast: daily.time.map((day, i) => ({
                date_label: dayLabel(day, german),
                max: temperature(daily.temperature_2m_max[i]!),
                min: temperature(daily.temperature_2m_min[i]!),
                icon_svg: iconSvg(daily.weather_code[i]!),
            })),
        };
    },
};

/** Whole degrees; never "-0". */
const temperature = (value: number): number => Math.round(value) || 0;

const DAYLIGHT_LABELS = {
    en: { title: 'Day length · 7 days', by: 'by', today: 'Today' },
    de: { title: 'Tageslänge · 7 Tage', by: 'bis', today: 'Heute' },
};
const DAYLIGHT_DAYS = 7;
// Day lengths within a week differ by seconds to minutes, so bars from zero would all look the same. The
// bars span the week's range instead and each carries its value: the shortest day is FLOOR % tall, a day
// MIN_SPAN longer 100 % (the longest day, if the week changes more).
const DAYLIGHT_FLOOR = 35; // percent
const DAYLIGHT_MIN_SPAN = 600; // seconds

/** Day length of today and the next six days as bars. */
export const daylight: Widget = {
    type: 'daylight',
    template: 'widgets/daylight.html',
    cacheTtl: 600,
    schema: { properties: PLACE },

    async fetch(cfg) {
        const german = isGerman(cfg);
        const { daily } = await forecast(cfg, {
            daily: 'daylight_duration,sunrise,sunset',
            forecast_days: String(DAYLIGHT_DAYS),
        });
        const seconds = daily.time.map((_, i) => daily.daylight_duration?.[i] ?? null);
        const known = seconds.filter(s => s !== null);
        if (!known.length) {
            throw new WidgetError('no day lengths in the answer');
        }
        const low = Math.min(...known);
        const span = Math.max(Math.max(...known) - low, DAYLIGHT_MIN_SPAN);
        const labels = DAYLIGHT_LABELS[german ? 'de' : 'en'];
        const [first, last] = [seconds[0], seconds.at(-1)];
        let change = null;
        if (first != null && last != null) {
            const minutes = Math.round((last - first) / 60);
            const sign = minutes > 0 ? '+' : minutes < 0 ? '\u2212' : '±';
            change = `${sign}${Math.abs(minutes)} min ${labels.by} ${weekdayOf(daily.time.at(-1)!, german)}`;
        }
        return {
            title: labels.title,
            change,
            bars: daily.time.map((day, i) => {
                const s = seconds[i]!;
                return {
                    left: ((i / DAYLIGHT_DAYS) * 100).toFixed(2),
                    // A day without a value gets no bar.
                    height: s === null ? null : (DAYLIGHT_FLOOR + ((100 - DAYLIGHT_FLOOR) * (s - low)) / span).toFixed(2),
                    value: s === null ? '–' : hoursMinutes(s).join(':'),
                    day: i === 0 ? labels.today : weekdayOf(day, german),
                    sun: sunTimes(daily.sunrise?.[i], daily.sunset?.[i]),
                    today: i === 0,
                };
            }),
        };
    },
};
