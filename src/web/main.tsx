import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Admin } from './pages/Admin';
import { Home } from './pages/Home';
import { Me } from './pages/Me';
import './style.css';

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
  if (a === 'g' && b && c === 'admin' && d) page = <Admin key={b} gameId={b} token={d} />;
  else if (a === 'g' && b && c === 'p' && d) page = <Me key={b + d} gameId={b} token={d} />;
  return (
    <>
      <header className="top">
        <a href="#/" className="brand">
          <span aria-hidden>🎁</span> Wichteln
        </a>
      </header>
      <main>{page}</main>
    </>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
