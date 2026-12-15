import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { WebSocket } from 'ws';
import { attachHub } from './hub.mjs';

const open = async (graceMs) => {
  const server = http.createServer();
  attachHub(server, () => true, () => {}, () => [], { graceMs });
  await new Promise((r) => server.listen(0, r));
  const port = server.address().port;
  const phone = async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=t`);
    ws.seen = [];
    ws.on('message', (m) => ws.seen.push(JSON.parse(m)));
    await new Promise((r) => ws.on('open', r));
    return ws;
  };
  return { server, phone };
};
const lastPhones = (ws) => ws.seen.filter((m) => m.type === 'status').at(-1)?.phones;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('a phone that drops silently still counts during the grace window, then is forgotten', async () => {
  const { server, phone } = await open(150);
  const a = await phone();
  const display = new WebSocket(`ws://127.0.0.1:${server.address().port}/ws?token=t&role=display`);
  display.seen = []; display.on('message', (m) => display.seen.push(JSON.parse(m)));
  await new Promise((r) => display.on('open', r));
  a.terminate(); // no goodbye: the app was backgrounded
  await wait(60);
  assert.equal(lastPhones(display), 1);
  await wait(200);
  assert.equal(lastPhones(display), 0);
  display.close(); server.close(); server.closeAllConnections?.();
});

test('a goodbye removes the phone at once, and any phone still in its grace window', async () => {
  const { server, phone } = await open(60_000);
  const a = await phone(); const b = await phone();
  const display = new WebSocket(`ws://127.0.0.1:${server.address().port}/ws?token=t&role=display`);
  display.seen = []; display.on('message', (m) => display.seen.push(JSON.parse(m)));
  await new Promise((r) => display.on('open', r));
  a.terminate(); await wait(60);
  b.send(JSON.stringify({ type: 'bye' })); b.close(); await wait(60);
  assert.equal(lastPhones(display), 0);
  display.close(); server.close(); server.closeAllConnections?.();
});
