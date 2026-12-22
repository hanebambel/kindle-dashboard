import './helpers.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agenda } from '../src/widgets/calendar.ts';

const TZ = `BEGIN:VTIMEZONE
TZID:Europe/Berlin
BEGIN:DAYLIGHT
TZOFFSETFROM:+0100
TZOFFSETTO:+0200
TZNAME:CEST
DTSTART:19810329T020000
RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU
END:DAYLIGHT
BEGIN:STANDARD
TZOFFSETFROM:+0200
TZOFFSETTO:+0100
TZNAME:CET
DTSTART:19961027T030000
RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU
END:STANDARD
END:VTIMEZONE`;
let uid = 0;
const ev = (summary: string, ...lines: string[]) =>
    ['BEGIN:VEVENT', `UID:${lines.find(l => l.startsWith('UID:'))?.slice(4) ?? ++uid}`, 'DTSTAMP:20260101T000000Z', `SUMMARY:${summary}`,
        ...lines.filter(l => !l.startsWith('UID:')), 'END:VEVENT'].join('\n');
const ics = (...events: string[]) => ['BEGIN:VCALENDAR', 'VERSION:2.0', TZ, ...events, 'END:VCALENDAR'].join('\n').replaceAll('\n', '\r\n');
const at = (t: string) => `DTSTART;TZID=Europe/Berlin:${t}`;
const until = (t: string) => `DTEND;TZID=Europe/Berlin:${t}`;
const now = new Date('2026-12-20T09:00:00+01:00');
const show = (texts: string[], { days = 40, max = 20, german = true, from = now } = {}) => agenda(texts, from, days, max, german) as any;
const whens = (texts: string[], opts = {}) => show(texts, opts).events.map((e: any) => `${e.summary}: ${e.when}`);

test('agenda: grouped by day, running events under today, ended ones gone', () => {
    const ctx = show([
        ics(ev('Zahnarzt', at('20261221T090000'), until('20261221T100000'))),
        ics(ev('Ferien', 'DTSTART;VALUE=DATE:20261218', 'DTEND;VALUE=DATE:20270107')),
        ics(ev('Tonne', 'DTSTART;VALUE=DATE:20261220')),
        ics(ev('Gestern', 'DTSTART;VALUE=DATE:20261219', 'DTEND;VALUE=DATE:20261220')),
        ics(ev('Frühstück', at('20261220T070000'), until('20261220T080000'))),
        ics(ev('Elternabend', 'DTSTART:20261220T173000Z', 'DTEND:20261220T190000Z')),
        ics(ev('Museum', at('20270116T150000'))),
        ics(ev('Zu weit weg', at('20270316T150000'))),
    ]);
    assert.deepEqual(
        ctx.events.map((e: any) => [e.summary, e.day_number, e.day_name, e.time, e.relative, e.today, e.new_day]),
        [
            ['Ferien', '20', 'So · Dez', '', 'heute', true, true],
            ['Tonne', '20', 'So · Dez', '', 'heute', true, false],
            ['Elternabend', '20', 'So · Dez', '18:30 Uhr', 'heute', true, false],
            ['Zahnarzt', '21', 'Mo · Dez', '09:00 Uhr', 'morgen', false, true],
            ['Museum', '16', 'Sa · Jan', '15:00 Uhr', 'in 27 Tagen', false, true],
        ],
    );
    assert.deepEqual([ctx.header, ctx.empty_label], ['Termine', 'Keine Termine']);
    assert.equal(show([], { german: false }).empty_label, 'No events');
});

test('agenda: series with a moved and a cancelled date', () => {
    const series = ics(
        ev('Training', 'UID:s', at('20261201T180000'), until('20261201T190000'), 'RRULE:FREQ=WEEKLY', 'EXDATE;TZID=Europe/Berlin:20261229T180000'),
        ev('Training verlegt', 'UID:s', 'RECURRENCE-ID;TZID=Europe/Berlin:20270105T180000', at('20270106T200000'), until('20270106T210000')),
    );
    assert.deepEqual(whens([series], { days: 25 }), [
        'Training: Di 22.12. 18:00 Uhr', 'Training verlegt: Mi 06.01. 20:00 Uhr', 'Training: Di 12.01. 18:00 Uhr',
    ]);
});

test('agenda: a date moved into the span although its series slot is outside', () => {
    const series = ics(
        ev('Rat', 'UID:m', at('20261001T180000'), until('20261001T190000'), 'RRULE:FREQ=MONTHLY'),
        ev('Rat', 'UID:m', 'RECURRENCE-ID;TZID=Europe/Berlin:20270101T180000', at('20261222T170000'), until('20261222T180000')),
    );
    assert.deepEqual(whens([series], { days: 7 }), ['Rat: Di 22.12. 17:00 Uhr']);
});

test('agenda: a single invitation to one date of a series', () => {
    const only = ics(ev('Nur einmal', 'UID:o', 'RECURRENCE-ID;TZID=Europe/Berlin:20261222T180000', at('20261222T180000'), until('20261222T190000')));
    assert.deepEqual(whens([only], { days: 7 }), ['Nur einmal: Di 22.12. 18:00 Uhr']);
});

test('agenda: series keep their hour across the clock change; birthdays keep their day', () => {
    const from = new Date('2026-03-27T12:00:00+01:00');
    const daily = ics(ev('Hund', at('20260101T080000'), until('20260101T083000'), 'RRULE:FREQ=DAILY'));
    assert.deepEqual(whens([daily], { from, days: 3 }), ['Hund: Sa 28.03. 08:00 Uhr', 'Hund: So 29.03. 08:00 Uhr', 'Hund: Mo 30.03. 08:00 Uhr']);
    const birthday = ics(ev('Geburtstag', 'DTSTART;VALUE=DATE:19800330', 'DTEND;VALUE=DATE:19800331', 'RRULE:FREQ=YEARLY'));
    assert.deepEqual(whens([birthday], { from, days: 7 }), ['Geburtstag: Mo 30.03. ganztags']);
    assert.deepEqual(whens([birthday], { from: new Date('2026-03-30T23:30:00+02:00'), days: 7 }), ['Geburtstag: Mo 30.03. ganztags']);
});

test('agenda: soonest first, cut to the maximum; special characters', () => {
    const many = [5, 3, 4].map(d => ics(ev(`T${d}`, at(`2027010${d}T100000`))));
    assert.deepEqual(whens(many, { max: 2 }), ['T3: So 03.01. 10:00 Uhr', 'T4: Mo 04.01. 10:00 Uhr']);
    assert.equal(show([ics(ev('Kaffee\\, <b>Kuchen</b> & mehr', at('20261221T100000')))]).events[0].summary, 'Kaffee, <b>Kuchen</b> & mehr');
    const lang = ics(ev('x', at('20261221T100000')).replace('SUMMARY:', 'SUMMARY;LANGUAGE=de:'));
    assert.equal(show([lang]).events[0].summary, 'x');
});
