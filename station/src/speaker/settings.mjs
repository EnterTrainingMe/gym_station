import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isMac } from './bluetooth.mjs';

/**
 * Volume 0..1, mute, and `speaker` = the one Bluetooth speaker the user chose from the phone (null = none: the station never
 * connects to, trusts or speaks on a speaker by itself). Kept across restarts in data/speaker.json.
 */
export const cleanSettings = (s) => ({
  volume: typeof s?.volume === 'number' && s.volume >= 0 && s.volume <= 1 ? Math.round(s.volume * 100) / 100 : 0.8,
  muted: s?.muted === true,
  speaker: isMac(s?.speaker) ? s.speaker.toUpperCase() : null,
});

export async function createSettings(dataDir) {
  const file = join(dataDir, 'speaker.json');
  let current = cleanSettings(await readFile(file, 'utf8').then(JSON.parse, () => null));
  return {
    get: () => current,
    async update(patch) {
      current = cleanSettings({ ...current, ...patch });
      await writeFile(file, JSON.stringify(current));
      return current;
    },
  };
}
