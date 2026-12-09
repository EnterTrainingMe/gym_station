import { loadCameras } from './cameras/cameras.mjs';
import { keepStreamsRegistered } from './live/go2rtc.mjs';
import { startRingBuffer } from './buffer/ringBuffer.mjs';
import { sweepOldClips } from './clips/clips.mjs';
import { createServer } from './http/server.mjs';
import { attachHub } from './realtime/hub.mjs';
import { makeHandler } from './realtime/protocol.mjs';

const { TOKEN, PORT = 8080, DATA = '/data', CAMERAS_FILE = '/config/cameras.json', DISPLAY_DIR = new URL('../../display', import.meta.url).pathname } = process.env;
if (!TOKEN) throw new Error('TOKEN is required');

const cameras = await loadCameras(CAMERAS_FILE);
keepStreamsRegistered(cameras);
for (const c of cameras) await startRingBuffer(DATA, c);
sweepOldClips(DATA);

const { server, isAuthorized } = createServer({ token: TOKEN, dataDir: DATA, cameras, displayDir: DISPLAY_DIR });
attachHub(server, isAuthorized, makeHandler(DATA, cameras));
server.listen(PORT, () => console.log(`station on ${PORT}, cameras: ${cameras.map((c) => c.id).join(', ')}`));
