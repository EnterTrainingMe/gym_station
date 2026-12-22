// The session badge, camera by camera. "Saving" = the session watches it AND its footage is arriving (status online).
export function sessionText(session, cameras) {
  let warn = !!session.warnings?.length;
  const parts = cameras.map((c) => {
    const name = c.name ?? c.id;
    if (session.cameras?.includes(c.id) && c.status === 'online') return `● ${name}`;
    if (c.error?.code === 'CAMERA_UNREACHABLE') return `○ ${name}: off`; // switched off on purpose is not a fault
    if (c.status === 'connecting') return `○ ${name}: starting`;
    warn = true;
    return `✕ ${name}: not saving`;
  });
  return { text: [`Session on${session.warnings?.length ? ` (${session.warnings.join(', ')})` : ''}`, ...parts].join('  ·  '), warn };
}
