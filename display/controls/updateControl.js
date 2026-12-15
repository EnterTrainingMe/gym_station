// "Update" on the Pi screen: the station only records the request, the Pi's updater installs it and the page reloads
// itself when the new station says hello.
export function createUpdateControl(getToken, onChange) {
  let status = null;
  const url = () => `/update?token=${encodeURIComponent(getToken())}`;
  const load = async (init) => {
    try {
      const res = await fetch(url(), init);
      if (res.ok) status = await res.json();
    } catch { /* station restarting: next poll */ }
    onChange();
  };
  setInterval(load, 15_000);
  load();
  return {
    /** Installed version as the station reports it: a tag like v1.0.0, or 'dev' for a hand-built image. */
    current: () => status?.current,
    /** null = nothing to show. */
    button() {
      if (!status) return null;
      if (status.requested || status.state?.state === 'installing') return { label: 'Updating…' };
      if (!status.available) return null;
      const failed = status.state?.state === 'failed' && status.state.version === status.latest;
      return { label: failed ? `Update failed, retry ${status.latest}` : `Update to ${status.latest}`, install: () => load({ method: 'POST' }) };
    },
  };
}
