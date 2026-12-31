// The session's warnings (empty = no badge: the red dots are enough), and which cameras get the red dot. "Saving" = the session watches it AND its footage is arriving (status online).
export function sessionText(session, cameras) {
  const saving = cameras.filter((c) => session.on && session.cameras?.includes(c.id) && c.status === 'online').map((c) => c.id);
  // Only a fault is named. Not on the screen (so not in the session), switched off on purpose, or starting, is not one.
  const faults = cameras.filter((c) => session.cameras?.includes(c.id) && !saving.includes(c.id) && c.error?.code !== 'CAMERA_UNREACHABLE' && c.status !== 'connecting').map((c) => `${c.name ?? c.id}: not saving`);
  const warnings = [...(session.warnings ?? []), ...faults];
  return { text: warnings.join('  ·  '), saving };
}
