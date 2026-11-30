import { VersionToast } from './VersionToast.tsx';

export function App() {
  return (
    <main style={{ fontFamily: 'system-ui, sans-serif', padding: 24 }}>
      <h1>OpenPocket starter</h1>
      <p>Edit <code>src/App.tsx</code> to begin. The health check is at <code>/api/health</code>.</p>
      <VersionToast />
    </main>
  );
}
