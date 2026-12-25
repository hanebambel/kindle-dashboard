import { envOf, FakeSource } from './helpers.ts';
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { Renderer } from '../src/render.ts';
import { createServer } from '../src/server.ts';
import { newDashboard, Store } from '../src/store.ts';
import { WIDGETS } from '../src/widgets/index.ts';

// kindle_client/setup.sh from start to end: typed lines go in, a folder plays the Kindle.

const servers: Server[] = [];
after(() => servers.forEach(s => s.close()));
/** Only on 127.0.0.1: on Linux the search would otherwise find it at every address from 127.0.0.1 to .254. */
async function listen(server: Server): Promise<string> {
    await new Promise<void>(ok => server.listen(0, '127.0.0.1', ok));
    servers.push(server);
    return String((server.address() as AddressInfo).port);
}
async function adapter(...dashboards: string[]): Promise<string> {
    const store = new Store(mkdtempSync(join(tmpdir(), 'kd-')), t => WIDGETS.has(t));
    for (const name of dashboards) store.save(name, newDashboard(name));
    const source = new FakeSource();
    const log = { warn: () => {}, error: () => {} };
    return listen(createServer({ store, source, renderer: new Renderer(envOf(source)), editorPassword: '', language: 'en', log }));
}

/** An unpacked ZIP and a Kindle, both below folders with a space in the name. */
function setup(conf?: string) {
    const root = mkdtempSync(join(tmpdir(), 'kd setup-'));
    const zip = join(root, 'my zip');
    const kindle = join(root, 'media', 'jan', 'Kindle 1');
    mkdirSync(join(zip, 'kindledashboard', 'bin'), { recursive: true });
    copyFileSync('kindle_client/setup.sh', join(zip, 'setup.sh'));
    writeFileSync(join(zip, 'kindledashboard', 'menu.json'), '{}');
    writeFileSync(join(zip, 'kindledashboard', 'bin', 'kindled'), 'new program');
    mkdirSync(join(kindle, 'documents'), { recursive: true });
    mkdirSync(join(kindle, 'extensions', 'other'), { recursive: true });
    const file = join(kindle, 'kindledashboard.conf');
    if (conf !== undefined) writeFileSync(file, conf);
    return { root, zip, kindle, conf: () => readFileSync(file, 'utf8'), file };
}

type Env = Record<string, string>;
const shells = ['sh', 'dash', 'bash'].filter(s => spawnSync(s, ['-c', ':']).status === 0);
function run({ root, zip }: { root: string; zip: string }, lines: string[], env: Env = {}, shell = 'sh'): Promise<{ code: number; out: string }> {
    return new Promise(done => {
        const child = execFile(
            shell, [join(zip, 'setup.sh')],
            // No KD_SUBNETS: a test must never search the real network.
            { env: { ...process.env, KD_ROOT: root, KD_SUBNETS: '', ...env }, timeout: 30_000 },
            (e, stdout, stderr) => done({ code: e ? Number(e.code ?? -1) : 0, out: stdout + stderr }),
        );
        child.stdin!.on('error', () => {}); // the script may stop before it has read everything
        child.stdin!.end(lines.map(l => `${l}\n`).join(''));
    });
}

for (const shell of shells) {
    test(`first run with ${shell}: finds Kindle and adapter, asks for the rest`, async () => {
        const port = await adapter('küche', 'morning');
        const s = setup();
        const { code, out } = await run(s, ['', '1', '', '', 's'], { KD_SUBNETS: '127.0.0', KD_PORT: port }, shell);
        assert.equal(code, 0, out);
        assert.deepEqual(s.conf().split('\n').slice(1), [`server_url=http://127.0.0.1:${port}`, 'dashboard=küche', 'device_id=kindle', 'poll_interval=60', ''], out);
        assert.equal(readFileSync(join(s.kindle, 'extensions/kindledashboard/bin/kindled'), 'utf8'), 'new program');
        assert.match(out, /Program +up to date/);
        assert.deepEqual(readdirSync(join(s.kindle, 'extensions')).sort(), ['kindledashboard', 'other']);
    });
}

test('changing the dashboard keeps every other line, also of a file from Windows', async () => {
    const port = await adapter('evening', 'morning');
    const s = setup(`# mine\r\nserver_url = http://127.0.0.1:${port}\r\n#dashboard=old\r\ndashboard=x\r\nlight_level=4\r\ndashboard = morning\r\ndevice_id=a\\tb & c\r\npoll_interval=30`);
    const { out } = await run(s, ['2', '1', 's']);
    assert.match(out, /Dashboard, number \[morning\]/);
    assert.equal(s.conf(), `# mine\r\nserver_url = http://127.0.0.1:${port}\r\n#dashboard=old\r\ndashboard=evening\r\nlight_level=4\r\ndevice_id=a\\tb & c\r\npoll_interval=30\n`);
});

test('without saving nothing changes', async () => {
    const before = 'server_url=http://127.0.0.1:1\ndashboard=d\ndevice_id=k\npoll_interval=60\n';
    for (const lines of [['3', 'other', 'q'], ['3', 'other'], []]) {
        const s = setup(before);
        const { out } = await run(s, lines);
        assert.match(out, /not saved/);
        assert.equal(s.conf(), before);
        assert.deepEqual(readdirSync(s.kindle).sort(), ['documents', 'extensions', 'kindledashboard.conf']);
    }
    const s = setup();
    const { out } = await run(s, ['']);
    assert.match(out, /not saved/);
    assert.equal(existsSync(s.file), false);
});

test('addresses: wrong ones are explained, unreachable ones only on request', async () => {
    const other = await listen(createHttpServer((_req, res) => res.end('<html>admin</html>')));
    const conf = 'server_url=http://127.0.0.1:1\ndashboard=d\ndevice_id=k\npoll_interval=60\n';
    const s = setup(conf);
    const { out } = await run(s, ['1', 'https://fuji', 'a b', 'localhost', `http://127.0.0.1:${other}/#tab-x`, 'n', '127.0.0.1:1', 'n', '127.0.0.1:2', 'y', 's']);
    assert.equal(out.match(/Not a valid address/g)?.length, 2, out);
    assert.match(out, /Kindle itself/);
    assert.match(out, /but not the Kindle dashboard adapter/);
    assert.match(out, /No answer from http:\/\/127\.0\.0\.1:1\n/);
    assert.equal(s.conf(), conf.replace(':1\n', ':2\n'));
});

test('an adapter without the list, one without dashboards, one without the chosen dashboard', async () => {
    const old = await listen(createHttpServer((req, res) => {
        res.statusCode = req.url === '/health' ? 200 : 404;
        res.end(req.url === '/health' ? '{"status":"ok"}' : '{"detail":"not found"}');
    }));
    let s = setup();
    let { out } = await run(s, [`127.0.0.1:${old}`, 'a/b', 'morning', 'bath', 'n', 's']);
    assert.match(out, /too old to list/);
    assert.match(out, /only letters/);
    assert.match(out, /program is still missing/);
    assert.match(s.conf(), new RegExp(`server_url=http://127.0.0.1:${old}\ndashboard=morning\ndevice_id=bath\n`));

    s = setup();
    ({ out } = await run(s, [`127.0.0.1:${await adapter()}`]));
    assert.match(out, /no dashboard yet/);

    s = setup('server_url=http://127.0.0.1:1\ndashboard=gone\ndevice_id=k\npoll_interval=60\n');
    ({ out } = await run(s, ['1', `127.0.0.1:${await adapter('new')}`, '', 's']));
    assert.match(out, /no dashboard "gone"/);
    assert.match(s.conf(), /\ndashboard=new\n/);
});

test('a hostile answer cannot reach the terminal or the file', async () => {
    const evil = await listen(createHttpServer((_req, res) => res.end('kindledashboard\n../x\n\x1b[2Jok\r\n\nb c\n')));
    const s = setup();
    const { code, out } = await run(s, [`127.0.0.1:${evil}`, '', '', 'n', 's']);
    assert.equal(code, 0, out);
    assert.match(out, /  1\) \[2Jok\nDashboard, number/);
    assert.ok(!out.includes('\x1b'));
    assert.match(s.conf(), /\ndashboard=\[2Jok\n/);
});

test('updating the program keeps the log and other files', async () => {
    const s = setup('server_url=http://127.0.0.1:1\ndashboard=d\ndevice_id=k\npoll_interval=60\n');
    const target = join(s.kindle, 'extensions', 'kindledashboard');
    mkdirSync(join(target, 'bin'), { recursive: true });
    writeFileSync(join(target, 'bin', 'kindled'), 'old program');
    writeFileSync(join(target, 'kindledashboard.log'), 'log');
    const { out } = await run(s, ['4', 'q']);
    assert.match(out, /other version[^]*up to date/);
    assert.equal(readFileSync(join(target, 'bin', 'kindled'), 'utf8'), 'new program');
    assert.deepEqual(readdirSync(target).sort(), ['bin', 'kindledashboard.log', 'menu.json']);
});

test('searches the private networks of this computer', async () => {
    const MAC = `lo0: flags=8049<UP,LOOPBACK,RUNNING,MULTICAST> mtu 16384
\tinet 127.0.0.1 netmask 0xff000000
en0: flags=8863<UP,BROADCAST,SMART,RUNNING,SIMPLEX,MULTICAST> mtu 1500
\tinet6 fe80::1%en0 prefixlen 64 secured scopeid 0xb
\tinet 192.168.178.20 netmask 0xffffff00 broadcast 192.168.178.255
en1: flags=8863<UP,BROADCAST,SMART,RUNNING,SIMPLEX,MULTICAST> mtu 1500
\tinet 192.168.178.21 netmask 0xffffff00 broadcast 192.168.178.255
\tinet 169.254.3.4 netmask 0xffff0000 broadcast 169.254.255.255
utun3: flags=8051<UP,POINTOPOINT,RUNNING,MULTICAST> mtu 1380
\tinet 10.8.0.2 --> 10.8.0.2 netmask 0xffffffff`;
    const LINUX = `1: lo: <LOOPBACK,UP,LOWER_UP> mtu 65536
    inet 127.0.0.1/8 scope host lo
2: wlan0: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500
    inet 10.0.7.9/24 brd 10.0.7.255 scope global dynamic wlan0
3: docker0: <NO-CARRIER,BROADCAST,MULTICAST,UP> mtu 1500
    inet 172.17.0.1/16 brd 172.17.255.255 scope global docker0
4: eth1: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500
    inet 84.1.2.3/24 brd 84.1.2.255 scope global eth1`;
    const cases: [string, string, string, string[]][] = [
        ['ifconfig', MAC, 'exit 1', ['192.168.178']],
        ['ip', LINUX, 'exit 127', ['10.0.7', '172.17.0']],
    ];
    for (const [tool, text, ifconfig, nets] of cases) {
        const s = setup();
        const bin = join(s.root, 'bin');
        mkdirSync(bin);
        const stub = (name: string, body: string) => {
            writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
            chmodSync(join(bin, name), 0o755);
        };
        stub('ifconfig', ifconfig);
        stub(tool, `cat <<'X'\n${text}\nX`);
        stub('curl', 'printf "%s\\n" "$@" >> "$KD_ROOT/asked"'); // nothing leaves this computer
        const env: Env = { ...(process.env as Env), PATH: `${bin}:${process.env.PATH}`, KD_ROOT: s.root };
        delete env.KD_SUBNETS;
        await new Promise<void>(done => {
            execFile('sh', [join(s.zip, 'setup.sh')], { env }, () => done()).stdin!.end();
        });
        const asked = readFileSync(join(s.root, 'asked'), 'utf8').match(/^http.*$/gm);
        assert.deepEqual(asked, nets.map(n => `http://${n}.[1-254]:8080/dashboards`));
    }
});
