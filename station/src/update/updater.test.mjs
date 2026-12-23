// update/update.sh against a fake docker and curl.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmod, copyFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';

const script = new URL('../../../update/update.sh', import.meta.url).pathname;
const inRepo = existsSync(script);

async function run(request, pingVersion, { local = false, before = null, images = {} } = {}) {
  const dir = await mkdtemp(`${tmpdir()}/sh-`);
  for (const d of ['update', 'data', 'bin']) await mkdir(`${dir}/${d}`);
  await copyFile(script, `${dir}/update/update.sh`);
  await writeFile(`${dir}/data/update-request`, request);
  // `local`: the registry is unreachable (pull fails) but the image of that release is still on the Pi
  await writeFile(`${dir}/bin/docker`, `#!/bin/sh\necho "$*" >> "${dir}/docker.log"\n${local ? 'case "$1" in pull) exit 1;; esac' : ''}\n`
    + `case "$1" in images) printf '${Object.entries(images).map(([tag, id]) => `ghcr.io/entertrainingme/gym-station:${tag} ${id}\\n`).join('')}';; esac\n`
    + `if [ "$1 $2" = "image inspect" ]; then for a in "$@"; do case "$a" in ${Object.entries(images).map(([tag, id]) => `*:${tag}) echo ${id};;`).join(' ')} esac; done; fi\n`);
  // `before`: what the station answers on the first ping only (the release running before the update)
  await writeFile(`${dir}/bin/curl`, `#!/bin/sh\nif [ -n "${before ?? ''}" ] && [ ! -f "${dir}/pinged" ]; then touch "${dir}/pinged"; echo '{"name":"gym-station","version":"${before}"}'; exit 0; fi\necho '{"name":"gym-station","version":"${pingVersion}"}'\n`);
  for (const f of ['bin/docker', 'bin/curl', 'update/update.sh']) await chmod(`${dir}/${f}`, 0o755);
  const { status } = spawnSync('bash', [`${dir}/update/update.sh`], { env: { PATH: `${dir}/bin:${process.env.PATH}`, PING_TRIES: '2', PING_WAIT: '0' } });
  const read = (f) => readFile(`${dir}/${f}`, 'utf8').catch(() => '');
  const state = await read('data/update-state.json');
  return { status, docker: await read('docker.log'), state: state && JSON.parse(state).state, previous: (await read('data/previous-version')).trim() };
}

test('installs a release that answers with its version', { skip: !inRepo }, async () => {
  const r = await run('v1.1.0', 'v1.1.0');
  assert.equal(r.status, 0);
  assert.equal(r.state, 'ok');
  assert.match(r.docker, /pull .*:v1\.1\.0\n.*tag .*:current .*:previous\ntag .*:v1\.1\.0 .*:current\ncompose up/);
});

test('rolls back a release that does not come up', { skip: !inRepo }, async () => {
  const r = await run('v1.1.0', 'v1.0.0');
  assert.equal(r.status, 1);
  assert.equal(r.state, 'failed');
  assert.match(r.docker, /tag \S+:previous \S+:current\ncompose up/);
});

test('old releases leave the card: the running one, the one before and the one asked for stay', { skip: !inRepo }, async () => {
  const image = 'ghcr.io/entertrainingme/gym-station';
  const r = await run('v1.3.0', 'v1.3.0', { images: { current: 'c', 'v1.2.0': 'c', previous: 'b', 'v1.1.0': 'b', 'v1.0.0': 'a', latest: 'z', 'v1.3.0': 'd' } });
  assert.equal(r.state, 'ok');
  const removed = [...new Set([...r.docker.matchAll(/^rmi (\S+)$/gm)].map((m) => m[1]))];
  assert.deepEqual(removed, [`${image}:v1.0.0`, `${image}:latest`]);
  assert.ok(r.docker.indexOf('rmi') < r.docker.indexOf('pull'), 'room is made before the download');
});

test('refuses anything that is not a release number', { skip: !inRepo }, async () => {
  const r = await run('latest; rm -rf /', 'x');
  assert.equal(r.status, 1);
  assert.equal(r.docker, '');
});

test('remembers the release that ran before, for rollback.sh', { skip: !inRepo }, async () => {
  assert.equal((await run('v1.1.0', 'v1.1.0')).previous, ''); // nothing was running before the first ping answered
  assert.equal((await run('v1.1.0', 'v1.1.0', { before: 'v1.0.0' })).previous, 'v1.0.0');
  assert.equal((await run('v1.1.0', 'v1.0.0', { before: 'v1.0.0' })).previous, ''); // a failed update remembers nothing
});

test('going back to a release already on the Pi works without the registry', { skip: !inRepo }, async () => {
  const r = await run('v1.0.0', 'v1.0.0', { local: true });
  assert.equal(r.state, 'ok');
  assert.match(r.docker, /image inspect \S+:v1\.0\.0/);
});

test('rollback.sh queues the request (default: the previous release) and starts the updater', { skip: !inRepo }, async () => {
  const dir = await mkdtemp(`${tmpdir()}/rb-`);
  for (const d of ['update', 'data', 'bin']) await mkdir(`${dir}/${d}`);
  await copyFile(new URL('../../../update/rollback.sh', import.meta.url).pathname, `${dir}/update/rollback.sh`);
  await writeFile(`${dir}/bin/systemctl`, `#!/bin/sh\necho "$*" >> "${dir}/systemctl.log"\n`);
  for (const f of ['bin/systemctl', 'update/rollback.sh']) await chmod(`${dir}/${f}`, 0o755);
  const go = (...args) => spawnSync('bash', [`${dir}/update/rollback.sh`, ...args], { env: { PATH: `${dir}/bin:${process.env.PATH}` } });
  assert.equal(go().status, 1); // nothing recorded yet
  await writeFile(`${dir}/data/previous-version`, 'v1.3.0\n');
  assert.equal(go().status, 0);
  assert.equal(await readFile(`${dir}/data/update-request`, 'utf8'), 'v1.3.0');
  assert.equal(go('v1.1.0').status, 0);
  assert.equal(await readFile(`${dir}/data/update-request`, 'utf8'), 'v1.1.0');
  assert.equal(go('latest; rm -rf /').status, 1);
  assert.match(await readFile(`${dir}/systemctl.log`, 'utf8'), /start gym-station-update.service/);
});
