import { useEffect, useState } from 'react';
import { POLL_MS, fetchVersion, isNewVersion, isPreviewHost } from './version.ts';

// Shows "New version ready: refresh" when a newer build is deployed.
// On preview deployments it refreshes the page by itself.
export function VersionToast() {
  const [fresh, setFresh] = useState(false);

  useEffect(() => {
    let current: string | null = null;
    const tick = async () => {
      const latest = await fetchVersion();
      if (current === null) current = latest;
      else if (isNewVersion(current, latest)) {
        if (isPreviewHost(window.location.hostname)) window.location.reload();
        else setFresh(true);
      }
    };
    void tick();
    const id = setInterval(tick, POLL_MS);
    return () => clearInterval(id);
  }, []);

  if (!fresh) return null;
  return (
    <div role="status" style={{ position: 'fixed', bottom: 16, left: 16, right: 16, padding: 12, background: '#111', color: '#fff', borderRadius: 8 }}>
      New version ready:{' '}
      <button onClick={() => window.location.reload()}>refresh</button>
    </div>
  );
}
