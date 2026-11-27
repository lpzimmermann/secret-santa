import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Admin } from './pages/Admin';
import { Game } from './pages/Game';
import { Home } from './pages/Home';
import { Join } from './pages/Join';
import './style.css';

// Hash routing: invite and admin tokens live in the URL fragment, which browsers
// never send to the server (not in requests, logs or referrers).
function useRoute() {
  const [hash, setHash] = useState(() => location.hash);
  useEffect(() => {
    const on = () => setHash(location.hash);
    addEventListener('hashchange', on);
    return () => removeEventListener('hashchange', on);
  }, []);
  return hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
}

function App() {
  const [a, b, c, d] = useRoute();
  let page = <Home />;
  if (a === 'g' && b && c === 'admin' && d) page = <Admin gameId={b} token={d} />;
  else if (a === 'g' && b && c === 'join' && d) page = <Join gameId={b} invite={d} />;
  else if (a === 'g' && b) page = <Game gameId={b} />;
  return (
    <>
      <header className="top">
        <a href="#/" className="brand">
          <span aria-hidden>🎁</span> ZK Wichteln
        </a>
      </header>
      <main>{page}</main>
      <footer className="foot">
        Umsetzung von <a href="https://arxiv.org/abs/2501.06515" target="_blank" rel="noreferrer">„ZK Secret Santa“</a>{' '}
        (Chystiakov &amp; Riabov, 2025) · Zero-Knowledge-Beweise mit Noir &amp; Barretenberg
      </footer>
    </>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
