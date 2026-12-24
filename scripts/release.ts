// Keeps the versions together and writes the text of a release.
//   npm version 0.3.0                    runs this as its "version" script: copies the version to io-package.json
//   node scripts/release.ts v0.3.0       checks the tag against both files and prints the release notes
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const REPO = 'hanebambel/kindle-dashboard';
const root = join(import.meta.dirname, '..');

type News = Record<string, { en: string; de?: string } | undefined>;

export function releaseNotes(tag: string, packageVersion: string, common: { version: string; news: News }): string {
    const version = tag.replace(/^v/, '');
    if (tag !== `v${version}` || packageVersion !== version || common.version !== version) {
        throw new Error(`versions differ: tag ${tag}, package.json ${packageVersion}, io-package.json ${common.version}`);
    }
    const news = common.news[version];
    if (!news?.en) {
        throw new Error(`io-package.json has no news for ${version}`);
    }
    // "www." on purpose: ioBroker refuses release files on github.com as "Invalid URL".
    // The version has to stay in the file name: ioBroker reads the adapter's name from it.
    const url = `https://www.github.com/${REPO}/releases/download/${tag}/iobroker.kindledashboard-${version}.tgz`;
    return `${news.en}
${news.de ? `\n${news.de}\n` : ''}
## Install or update

In the ioBroker admin: Adapters → expert mode → "Install from custom URL" → tab "Custom", then enter this address
(with \`www.\`, ioBroker refuses it otherwise):

\`\`\`
${url}
\`\`\`

Or on the ioBroker host: \`iobroker url ${url}\`

Or download \`iobroker.kindledashboard-${version}.tgz\` below and choose it in the tab "From file" of the same dialog.

## Kindle

\`kindledashboard-kindle.zip\` is the program for the Kindle. The button "Set up a Kindle" in the
dashboard editor explains the steps and offers the finished configuration file.
`;
}

if (import.meta.main) {
    const read = (file: string) => JSON.parse(readFileSync(join(root, file), 'utf8'));
    const { version } = read('package.json');
    if (process.env.npm_lifecycle_event === 'version') {
        const path = join(root, 'io-package.json');
        const text = readFileSync(path, 'utf8').replace(/("version": )"[^"]*"/, `$1"${version}"`);
        writeFileSync(path, text);
        releaseNotes(`v${version}`, version, JSON.parse(text).common);
    } else {
        console.log(releaseNotes(process.argv[2] ?? '', version, read('io-package.json').common));
    }
}
