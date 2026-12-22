/** Short weekday names, Monday first. */
const WEEKDAYS = {
    en: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
    de: ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'],
};

/** Name of a weekday as getDay() counts it (0 = Sunday). */
export const weekday = (day: number, german: boolean): string => WEEKDAYS[german ? 'de' : 'en'][(day + 6) % 7]!;
