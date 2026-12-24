import assert from 'node:assert/strict';
import { test } from 'node:test';
import { releaseNotes } from '../scripts/release.ts';

test('release notes: only for matching versions with news, with a link ioBroker accepts', () => {
    const common = { version: '1.2.0', news: { '1.2.0': { en: 'New', de: 'Neu' } } };
    const link = /https:\/\/(\S+)\/hanebambel\/kindle-dashboard\/releases\/download\/v1\.2\.0\/(\S+\.tgz)/;
    const [, host, file] = link.exec(releaseNotes('v1.2.0', '1.2.0', common))!;
    assert.notEqual(host, 'github.com'); // js-controller: "Cannot install from GitHub. Invalid URL"
    assert.equal(/\.([-_\w]+)-[.\d]+/.exec(file!)?.[1], 'kindledashboard'); // how js-controller finds the adapter's name
    for (const [tag, version, c] of [
        ['v1.2.1', '1.2.0', common],
        ['1.2.0', '1.2.0', common],
        ['', '1.2.0', common],
        ['v1.2.0', '1.1.0', common],
        ['v1.2.0', '1.2.0', { ...common, version: '1.1.0' }],
        ['v1.2.0', '1.2.0', { ...common, news: {} }],
    ] as const) {
        assert.throws(() => releaseNotes(tag, version, c), /versions differ|no news/, tag);
    }
});
