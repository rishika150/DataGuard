import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, Route, Routes } from 'react-router-dom';
import { SessionProvider, useSession } from './auth/session';
import { Shell } from './components/Shell';
import { Empty, PageHead } from './components/ui';
import { Audit } from './pages/Audit';
import { IncidentDetail, Incidents } from './pages/Incidents';
import { Login } from './pages/Login';
import { Overview } from './pages/Overview';
import { RunDetail, Runs } from './pages/Runs';
import { Settings } from './pages/Settings';
import { SourceDetail, Sources } from './pages/Sources';
import { applyInitialTheme } from './theme';
import { WorkspaceProvider } from './workspace';
import './styles.css';

const Missing = ({ text }: { text: string }) => (
  <>
    <PageHead title="Page unavailable" />
    <Empty>
      {text} <Link to="/">Go to the overview</Link>
    </Empty>
  </>
);

function App() {
  const { user, checking, can } = useSession();
  if (checking) return <div className="boot" role="status" aria-label="Loading" />;
  if (!user) return <Login />;
  return (
    <Routes>
      <Route
        element={
          <WorkspaceProvider>
            <Shell />
          </WorkspaceProvider>
        }
      >
        <Route index element={<Overview />} />
        <Route path="sources" element={<Sources />} />
        <Route path="sources/:id" element={<SourceDetail />} />
        <Route path="runs" element={<Runs />} />
        <Route path="runs/:id" element={<RunDetail />} />
        <Route path="incidents" element={<Incidents />} />
        <Route path="incidents/:id" element={<IncidentDetail />} />
        <Route path="audit" element={<Audit />} />
        <Route path="settings" element={can('ADMIN') ? <Settings /> : <Missing text="Settings are available to admins only." />} />
        <Route path="*" element={<Missing text="This page does not exist." />} />
      </Route>
    </Routes>
  );
}

applyInitialTheme();
createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <BrowserRouter>
      <SessionProvider>
        <App />
      </SessionProvider>
    </BrowserRouter>
  </StrictMode>,
);
