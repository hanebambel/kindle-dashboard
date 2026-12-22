import { WidgetError } from './types.ts';

/** GET with a timeout. Every failure becomes a WidgetError that says what was asked for. */
export async function get(what: string, url: string | URL, timeoutMs = 5000, headers: Record<string, string> = {}): Promise<Response> {
    let response: Response;
    try {
        response = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
    } catch (e) {
        const error = e as Error & { cause?: Error };
        throw new WidgetError(`${what}: ${error.name === 'TimeoutError' ? 'no answer' : (error.cause?.message ?? error.message)}`);
    }
    if (!response.ok) {
        throw new WidgetError(`${what}: HTTP ${response.status}`);
    }
    return response;
}

export async function getJson<T>(what: string, url: string | URL): Promise<T> {
    const response = await get(what, url);
    try {
        return (await response.json()) as T;
    } catch {
        throw new WidgetError(`${what}: unreadable answer`);
    }
}
