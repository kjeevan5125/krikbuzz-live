import '@fontsource-variable/big-shoulders';
import '@fontsource-variable/instrument-sans';
import './index.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, Route, Routes } from 'react-router-dom';
import { Layout } from './components/Layout';
import { SessionProvider } from './lib/session';
import { Admin } from './pages/Admin';
import { AuthPage } from './pages/AuthPage';
import { Home } from './pages/Home';
import { MatchPage } from './pages/MatchPage';

const NotFound = () => (
  <div className="px-4 py-16 text-center"><h1 className="font-board text-4xl font-extrabold">Page not found</h1><p className="mt-2 text-muted">That address doesn't match anything here.</p><Link to="/" className="btn-primary mt-6">See all matches</Link></div>
);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <SessionProvider>
      <BrowserRouter>
        <Routes>
          <Route element={<Layout />}>
            <Route index element={<Home />} />
            <Route path="match/:id" element={<MatchPage />} />
            <Route path="login" element={<AuthPage key="login" mode="login" />} />
            <Route path="signup" element={<AuthPage key="signup" mode="signup" />} />
            <Route path="admin" element={<Admin />} />
            <Route path="*" element={<NotFound />} />
          </Route>
        </Routes>
      </BrowserRouter>
    </SessionProvider>
  </StrictMode>,
);

if ('serviceWorker' in navigator && import.meta.env.PROD) addEventListener('load', () => void navigator.serviceWorker.register('/sw.js').catch(() => {}));
