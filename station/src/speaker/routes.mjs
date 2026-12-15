import { StationError } from '../errors/errors.mjs';
import { json, readJson } from '../http/respond.mjs';

/**
 * The speaker, driven from the phone (the station has no keyboard):
 * Opt-in: nothing is used until /connect; `connected`/`devices[].connected` mean "the speaker the user chose, and it is connected".
 * GET /speaker -> {connected, devices:[{mac,name,paired,connected}], voices:['en','fr'], volume, muted, speaker: chosen mac|null}
 * PUT /speaker/settings {volume?: 0..1, muted?: bool}: mute silences the countdown and cues but keeps the connection
 * POST /speaker/scan | /connect {mac} | /disconnect {mac?} | /say {text, lang?} (the "test voice" button, later live cues)
 */
export const speakerRoutes = ({ bluetooth, speech, settings, isAuthorized }) => async (req, res, u) => {
  if (u.pathname !== '/speaker' && !u.pathname.startsWith('/speaker/')) return false;
  if (!isAuthorized(u)) return json(res, 401, { code: 'UNAUTHORIZED', message: 'wrong token' }), true;
  const state = async (devices) => {
    const list = devices ?? await bluetooth.list();
    const chosen = settings.get().speaker;
    const ours = list.map((d) => ({ ...d, connected: d.connected && d.mac === chosen }));
    return { connected: ours.find((d) => d.connected) ?? null, devices: ours, voices: await speech.voices(), ...settings.get() };
  };
  const action = u.pathname.slice('/speaker/'.length);
  if (req.method === 'GET' && u.pathname === '/speaker') return json(res, 200, await state()), true;
  if (req.method === 'PUT' && action === 'settings') {
    const body = await readJson(req);
    await settings.update({ ...(typeof body.volume === 'number' && { volume: body.volume }), ...(typeof body.muted === 'boolean' && { muted: body.muted }) });
    return json(res, 200, await state()), true;
  }
  if (req.method !== 'POST') return false;
  if (action === 'scan') return json(res, 200, await state(await bluetooth.scan())), true;
  if (action === 'connect') {
    const { mac } = await readJson(req);
    await bluetooth.connect(mac);
    await settings.update({ speaker: mac }); // the opt-in
    return json(res, 200, await state()), true; }
  if (action === 'disconnect') {
    await bluetooth.disconnect((await readJson(req)).mac);
    await settings.update({ speaker: null }); // the opt-out
    return json(res, 200, await state()), true; }
  if (action === 'say') {
    const { text, lang } = await readJson(req);
    if (typeof text !== 'string' || !text.trim()) throw new StationError('INVALID_SPEAKER', 'text required');
    if (settings.get().muted) throw new StationError('SPEAKER_MUTED', 'unmute first', 409);
    if (!await bluetooth.connected(settings.get().speaker ?? 'none')) throw new StationError('SPEAKER_NOT_FOUND', 'no speaker connected', 409);
    await speech.say(text, lang);
    return json(res, 200, { ok: true }), true;
  }
  return false;
};
