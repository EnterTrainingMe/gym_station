// update/update.sh against a fake docker and curl.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmod, copyFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';

const script = new URL('../../../update/update.sh', import.meta.url).pathname;
const inRepo = existsSync(script);

async function run(request, pingVersion) {
  const dir = await mkdtemp(`${tmpdir()}/sh-`);
  for (const d of ['update', 'data', 'bin']) await mkdir(`${dir}/${d}`);
  await copyFile(script, `${dir}/update/update.sh`);
  await writeFile(`${dir}/data/update-request`, request);
  await writeFile(`${dir}/bin/docker`, `#!/bin/sh\necho "$*" >> "${dir}/docker.log"\n`);
  await writeFile(`${dir}/bin/curl`, `#!/bin/sh\necho '{"name":"gym-station","version":"${pingVersion}"}'\n`);
  for (const f of ['bin/docker', 'bin/curl', 'update/update.sh']) await chmod(`${dir}/${f}`, 0o755);
  const { status } = spawnSync('bash', [`${dir}/update/update.sh`], { env: { PATH: `${dir}/bin:${process.env.PATH}`, PING_TRIES: '2', PING_WAIT: '0' } });
  const read = (f) => readFile(`${dir}/${f}`, 'utf8').catch(() => '');
  const state = await read('data/update-state.json');
  return { status, docker: await read('docker.log'), state: state && JSON.parse(state).state };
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

test('refuses anything that is not a release number', { skip: !inRepo }, async () => {
  const r = await run('latest; rm -rf /', 'x');
  assert.equal(r.status, 1);
  assert.equal(r.docker, '');
});
