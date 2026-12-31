import { loadToken, loadCode } from './config/config.mjs';
import { createCameraManager } from './cameras/manager.mjs';
import { keepStreamsRegistered } from './live/go2rtc.mjs';
import { scheduleClipSweep, cutClip } from './clips/clips.mjs';
import { initLog, log } from './logging/log.mjs';
import { createServer } from './http/server.mjs';
import { makeAuth } from './http/auth.mjs';
import { staticRoutes } from './http/static.mjs';
import { cameraRoutes } from './cameras/routes.mjs';
import { delayedRoutes } from './buffer/delayed.mjs';
import { setupRoutes } from './setup/routes.mjs';
import { pairRoutes } from './pairing/routes.mjs';
import { diagnosticsRoutes } from './diagnostics/routes.mjs';
import { createUploads } from './clips/upload.mjs';
import { clipRoutes } from './clips/routes.mjs';
import { createUpdates } from './update/updates.mjs';
import { updateRoutes } from './update/routes.mjs';
import { createSettings } from './speaker/settings.mjs';
import { createBluetooth } from './speaker/bluetooth.mjs';
import { createSpeech } from './speaker/speech.mjs';
import { createCountdown, WORDS } from './speaker/countdown.mjs';
import { speakerRoutes } from './speaker/routes.mjs';
import { createSessions } from './session/session.mjs';
import { createLiveCoach } from './live/coach.mjs';
import { liveRoutes } from './live/routes.mjs';
import { sessionRoutes } from './session/routes.mjs';
import { scheduleSessionCleanup } from './session/cleanup.mjs';
import { attachHub } from './realtime/hub.mjs';
import { cleanBy } from './screen/screen.mjs';
import { makeHandler } from './realtime/protocol.mjs';
import { createArchive, scheduleArchiveSweep } from './archive/archive.mjs';
import { archiveRoutes } from './archive/routes.mjs';
import { createAnalysis } from './analysis/analysis.mjs';
import { createBroadcast } from './broadcast/broadcast.mjs';
import { broadcastRoutes } from './broadcast/routes.mjs';
import { createSetClips } from './clips/setClip.mjs';

const { PORT = 8090, DATA = '/data', CAMERAS_FILE = `${DATA}/cameras.json`, GYM_HOST, VERSION = 'dev',
  DISPLAY_DIR = new URL('../../display', import.meta.url).pathname } = process.env;
const port = Number(PORT);

await initLog(DATA);
const token = await loadToken(DATA, process.env.TOKEN);
const code = await loadCode(DATA, process.env.CODE);
let hub = { broadcast: () => {} };
const archive = createArchive({ dataDir: DATA });
// The public live page, switched on by hand only.
const live = createBroadcast({ broadcast: (m) => hub.broadcast(m) });
const manager = await createCameraManager({ dataDir: DATA, file: CAMERAS_FILE, onSegment: (cameraId, path, seg) => { live.offer(cameraId, path, seg); return archive.offer(cameraId, path, seg); } });
keepStreamsRegistered(() => manager.list());
scheduleClipSweep(DATA);

const isAuthorized = makeAuth(token);
const bluetooth = createBluetooth();
const speakerSettings = await createSettings(DATA);
const speech = createSpeech({ dataDir: DATA, settings: speakerSettings });
const speakerOn = () => (speakerSettings.get().speaker ? bluetooth.connected(speakerSettings.get().speaker).then(Boolean, () => false) : false); // opt-in only
// Every word is also sent to the phones ({type:'say'}): a phone that opted in speaks it with its own voice, so no speaker is needed.
const countdown = createCountdown({
  canSpeak: async () => true,
  say: async (text, lang) => {
    hub.broadcast({ type: 'say', text, lang });
    if (await speakerOn()) speech.say(text, lang).catch((e) => log('warn', 'countdown_say_failed', { message: e.message }));
  },
  prepare: async (texts, lang) => { if (await speakerOn()) await speech.prepare(texts, lang); },
});
// Countdown words are synthesised once at boot (cached wavs): the first rest after a restart is as fast as the others.
speech.voices().then((langs) => langs.forEach((l) => speech.prepare(WORDS[l], l)));
// Each set filmed here is measured here (skeleton + bar speed, src/analysis/), one at a time.
const analysis = createAnalysis({ dataDir: DATA, broadcast: (m) => hub.broadcast(m) });
const uploads = createUploads({ dataDir: DATA, broadcast: (m) => hub.broadcast(m) });
const measureClip = (clipId) => analysis.enqueue(clipId);
// The live rep counter (+ phases, one generic spoken line): fed by the session's pose worker, shown on the screen and the phones.
const coach = await createLiveCoach({ dataDir: DATA, broadcast: (m) => hub.broadcast(m), say: (text, lang) => countdown.say(text, lang) });
const sessions = createSessions({ dataDir: DATA, manager, onKeypoints: coach.feed, broadcast: (m) => hub.broadcast(m), phones: () => hub.phones?.() ?? 1, onClip: measureClip, makeRoom: archive.trim, onStop: (why) => live.stop(why),
  onScreen: () => { const ids = handler.activeCameras(); return ids.length ? ids : manager.list().map((c) => c.id); } });
archive.setEnabled((cameraId) => sessions.activeId() !== null && (cameraId === undefined || sessions.watching(cameraId))); // the whole session is archived, today only
// A set marked done in the app: its clip is found by the reps, no Record button.
const setClips = createSetClips({ dataDir: DATA, manager, broadcast: (m) => hub.broadcast(m), onClip: measureClip, tracks: sessions.tracks, earliestStart: sessions.earliestStart, shared: sessions.shared,
  onCut: (cameraId, from, to, how) => { sessions.noteManual(cameraId, 'start', from); sessions.noteManual(cameraId, 'stop', to, how); } });
const handler = makeHandler(DATA, manager, {
  onSetDone: (msg) => { sessions.notePerson(cleanBy(msg.by)); return setClips(msg); },
  onSetInfo: (info) => { sessions.notePerson(info?.by); live.noteSetInfo(info); sessions.noteSetInfo(info); coach.noteSetInfo(info); countdown.schedule(info).catch((e) => log('warn', 'countdown_failed', { message: e.message })); },
  onScreen: sessions.screenChanged,
  onManual: (cameraId, phase) => sessions.noteManual(cameraId, phase),
  onClip: measureClip,
  onEvent: (event) => { sessions.noteEvent(event?.id); live.noteEvent(event); if (!event) { archive.show(); live.hide('private', false); live.hide('lift', false); } },
  onOffAir: live.hide,
  onPrivate: (on) => {
    live.hide('private', on);
    for (const c of manager.list()) sessions.noteManual(c.id, on ? 'start' : 'stop'); // the session cuts no clip of that moment either
    if (on) archive.hide().catch((e) => log('error', 'archive_hide_failed', { message: e.message }));
    else archive.show();
  },
});
const updates = createUpdates({ dataDir: DATA, current: VERSION, isBusy: () => handler.snapshot().some((m) => m.type === 'recording') });
updates.start();
const server = createServer([
  diagnosticsRoutes({ dataDir: DATA, manager, isAuthorized, version: VERSION, display: handler.display, analysis: analysis.stats }),
  updateRoutes({ updates, isAuthorized }),
  liveRoutes({ coach, isAuthorized }),
  speakerRoutes({ bluetooth, speech, settings: speakerSettings, isAuthorized }),
  pairRoutes({ port, token, code, hostOverride: GYM_HOST }),
  delayedRoutes({ ringOf: manager.ring, isAuthorized, archive }),
  cameraRoutes({ manager, isAuthorized, onChanged: () => hub.broadcast({ type: 'camerasChanged' }) }),
  setupRoutes({ isAuthorized }),
  archiveRoutes({ dataDir: DATA, archive, isAuthorized, cut: async (cameraId, from, to) => cutClip(DATA, await archive.asRing(cameraId), from, to, { fps: manager.list().find((c) => c.id === cameraId)?.video?.fps, saved: true }) }),
  broadcastRoutes({ broadcast: live, sessions, manager, isAuthorized }),
  sessionRoutes({ dataDir: DATA, sessions, isAuthorized }),
  clipRoutes({ dataDir: DATA, isAuthorized, onOverlay: (clipId) => hub.broadcast({ type: 'overlay', clipId }), analysis, uploads, onClaim: (clipId) => hub.broadcast({ type: 'autoClip', clipId }) }),
  staticRoutes({ displayDir: DISPLAY_DIR }),
]);
const boot = Date.now(); // a display that sees a new value was loaded before a restart (deploy): it reloads itself
hub = attachHub(server, isAuthorized, handler, () => [{ type: 'hello', boot }, ...handler.snapshot(), { type: 'session', ...sessions.info() }, { type: 'broadcast', ...live.info() }]);
scheduleSessionCleanup(DATA, sessions.activeId);
scheduleArchiveSweep(archive);
sessions.resume();
analysis.resume();
server.listen(port, () => log('info', 'station_started', { port, cameras: manager.list().map((c) => c.id) }));
process.on('unhandledRejection', (e) => log('error', 'unhandled_rejection', { message: e?.message, stack: e?.stack }));
