import ical, { type EventInstance, type VEvent } from 'node-ical';
import { DAVClient } from 'tsdav';
import { hhmm } from '../source.ts';
import { weekday } from './labels.ts';
import { isGerman, num, text, WidgetError, type Widget } from './types.ts';

const ICLOUD = 'https://caldav.icloud.com';
const DAY = 24 * 3600_000;

const LABELS = {
    en: {
        header: 'Upcoming',
        empty: 'No events',
        allDay: 'all day',
        clock: '',
        months: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
        relative: ['today', 'tomorrow', 'in # days'],
    },
    de: {
        header: 'Termine',
        empty: 'Keine Termine',
        allDay: 'ganztags',
        clock: ' Uhr',
        months: ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'],
        relative: ['heute', 'morgen', 'in # Tagen'],
    },
};

const two = (n: number): string => String(n).padStart(2, '0');
const dateOf = (d: Date): Date => new Date(d.getFullYear(), d.getMonth(), d.getDate());

/** Events in the iCalendar texts that are running or begin within `days` days, soonest first. */
export function upcoming(icsTexts: string[], now: Date, days: number): EventInstance[] {
    const to = new Date(now.getTime() + days * DAY);
    const found: EventInstance[] = [];
    let unreadable: unknown = null;
    for (const ics of icsTexts) {
        try {
            for (const item of Object.values(ical.sync.parseICS(ics))) {
                if (item?.type === 'VEVENT') {
                    found.push(...ical.expandRecurringEvent(item as VEvent, { from: now, to, expandOngoing: true }));
                }
            }
        } catch (e) {
            // One broken entry must not hide the others.
            unreadable = e;
        }
    }
    if (unreadable && !found.length) {
        throw new WidgetError(`calendar: unreadable entry (${(unreadable as Error).message})`);
    }
    return found
        .filter(e => e.end > now || e.start >= now)
        .sort((a, b) => a.start.getTime() - b.start.getTime() || Number(b.isFullDay) - Number(a.isFullDay));
}

/** Template variables of the calendar tile. */
export function agenda(icsTexts: string[], now: Date, days: number, max: number, german: boolean): Record<string, unknown> {
    const labels = LABELS[german ? 'de' : 'en'];
    const today = dateOf(now);
    let previousDay = NaN;
    const events = upcoming(icsTexts, now, days)
        .slice(0, max)
        .map(({ start, isFullDay, summary }) => {
            const dateLabel = `${weekday(start.getDay(), german)} ${two(start.getDate())}.${two(start.getMonth() + 1)}.`;
            const timeLabel = isFullDay ? labels.allDay : hhmm(start) + labels.clock;
            // An event that is already running (a trip, school holidays) belongs to today.
            const day = start < today ? today : dateOf(start);
            const ahead = Math.round((day.getTime() - today.getTime()) / DAY);
            const newDay = day.getTime() !== previousDay;
            previousDay = day.getTime();
            return {
                summary: typeof summary === 'string' ? summary : String(summary?.val ?? ''),
                when: `${dateLabel} ${timeLabel}`,
                date_label: dateLabel,
                time_label: timeLabel,
                // For the agenda layout: a date box per day, the event beside it.
                day_number: String(day.getDate()),
                day_name: `${weekday(day.getDay(), german)} · ${labels.months[day.getMonth()]}`,
                time: isFullDay ? '' : timeLabel,
                relative: labels.relative[Math.min(ahead, 2)]!.replace('#', String(ahead)),
                today: ahead === 0,
                new_day: newDay, // only the first event of a day carries the date box
            };
        });
    return { events, header: labels.header, empty_label: labels.empty };
}

/** The entries of one calendar that touch the time span, as iCalendar texts. */
export async function readCalendar(
    serverUrl: string,
    username: string,
    password: string,
    name: string,
    from: Date,
    to: Date,
): Promise<string[]> {
    try {
        const client = new DAVClient({
            serverUrl,
            credentials: { username, password },
            authMethod: 'Basic',
            defaultAccountType: 'caldav',
            fetchOptions: { signal: AbortSignal.timeout(30_000) }, // for all requests together
        });
        await client.login();
        const calendars = await client.fetchCalendars();
        const calendar = calendars.find(c => c.displayName === name);
        if (!calendar) {
            const names = calendars.map(c => c.displayName).join(', ');
            throw new WidgetError(`no calendar named ${name} (there are: ${names})`);
        }
        const objects = await client.fetchCalendarObjects({
            calendar,
            timeRange: { start: from.toISOString(), end: to.toISOString() },
        });
        return objects.map(o => String(o.data ?? '')).filter(Boolean);
    } catch (e) {
        if (e instanceof WidgetError) {
            throw e;
        }
        const error = e as Error & { cause?: Error };
        const reason = error.name === 'TimeoutError' ? 'no answer' : (error.cause?.message ?? error.message);
        throw new WidgetError(`calendar: ${reason}`);
    }
}

export const calendar: Widget = {
    type: 'calendar',
    template: 'widgets/calendar.html',
    cacheTtl: 300,
    schema: {
        required: ['username', 'password', 'calendar_name'],
        properties: {
            username: { type: 'string', title: 'iCloud username (email)' },
            password: {
                type: 'string',
                title: 'App-specific password',
                format: 'password',
                default: '$icloud_app_password',
            },
            calendar_name: { type: 'string', title: 'Calendar name' },
            max_events: { type: 'integer', title: 'Max events', default: 5, minimum: 1, maximum: 20 },
            lookahead_days: { type: 'integer', title: 'Lookahead days', default: 7, minimum: 1, maximum: 366 },
            date_time_format: {
                type: 'string',
                title: 'Date/time format',
                default: 'default',
                enum: ['default', 'german'],
                enum_titles: ['Default', 'German'],
            },
        },
    },

    async fetch(cfg, { secret }) {
        const now = new Date();
        const days = Math.trunc(num(cfg, 'lookahead_days', 7, 1, 366));
        const texts = await readCalendar(
            ICLOUD,
            secret(text(cfg, 'username')),
            secret(text(cfg, 'password')),
            text(cfg, 'calendar_name'),
            now,
            new Date(now.getTime() + days * DAY),
        );
        const german = isGerman(cfg) || text(cfg, 'date_time_format').toLowerCase() === 'german';
        return agenda(texts, now, days, Math.trunc(num(cfg, 'max_events', 5, 1, 20)), german);
    },
};
