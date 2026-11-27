import { StrictMode, Suspense, lazy, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, Navigate, RouterProvider, useParams } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import './styles.css';
import { initAuth, signIn } from './lib/auth';
import { Shell, ClientPage } from './components/Shell';
import { Loading } from './components/ui';
import Home from './pages/Home';

const Invite = lazy(() => import('./pages/Invite'));
const ServiceDesk = lazy(() => import('./pages/ServiceDesk'));
const Library = lazy(() => import('./pages/Library'));
const Overview = lazy(() => import('./pages/Overview'));
const IntakeReview = lazy(() => import('./pages/IntakeReview'));
const GapAnalysis = lazy(() => import('./pages/GapAnalysis'));
const Proposal = lazy(() => import('./pages/Proposal'));
const Plan = lazy(() => import('./pages/Plan'));
const Operations = lazy(() => import('./pages/Operations'));
const Backup = lazy(() => import('./pages/Backup'));
const Records = lazy(() => import('./pages/Records'));
const Incidents = lazy(() => import('./pages/Incidents'));
const IntakeForm = lazy(() => import('./portal/IntakeForm'));
const Approve = lazy(() => import('./portal/Approve'));
const StepOk = lazy(() => import('./portal/StepOk'));
const RequestForm = lazy(() => import('./portal/RequestForm'));

const qc = new QueryClient({ defaultOptions: { queries: { staleTime: 15_000, retry: 1 } } });

const CLIENT_SCREENS: Record<string, React.ComponentType<{ clientId: string }>> = {
  overview: Overview, intake: IntakeReview, gaps: GapAnalysis, proposal: Proposal, plan: Plan,
  ops: Operations, backup: Backup, records: Records, incidents: Incidents,
};

function ClientRoute() {
  const { id = '', screen = 'overview' } = useParams();
  const Screen = CLIENT_SCREENS[screen];
  if (!Screen) return <Navigate to={`/clients/${id}/overview`} replace />;
  return (
    <ClientPage clientId={id}>
      <Screen clientId={id} />
    </ClientPage>
  );
}

function AuthErrorPage() {
  const [retryError, setRetryError] = useState(false);
  return (
    <main style={{ maxWidth: 620, margin: '12vh auto', padding: 24 }}>
      <section className="card pad" role="alert">
        <h1>Sign-in could not be completed</h1>
        <p>The sign-in response could not be safely verified. No authorization code was accepted.</p>
        {retryError && <p className="error">Secure sign-in could not be started in this browser.</p>}
        <button className="btn" onClick={() => { void signIn().catch(() => setRetryError(true)); }}>Try signing in again</button>
      </section>
    </main>
  );
}

const S = (el: React.ReactNode) => <Suspense fallback={<Loading />}>{el}</Suspense>;

const router = createBrowserRouter([
  { path: '/', element: <Navigate to="/home" replace /> },
  { path: '/auth/error', element: <AuthErrorPage /> },
  // Client-facing routes: no side menu, no account (spec 4)
  { path: '/p/intake/:token', element: S(<IntakeForm />) },
  { path: '/p/approve/:token', element: S(<Approve />) },
  { path: '/p/ok/:token', element: S(<StepOk />) },
  { path: '/p/request/:token', element: S(<RequestForm />) },
  {
    element: <Shell />,
    children: [
      { path: '/home', element: <Home /> },
      { path: '/links', element: S(<Invite />) },
      { path: '/desk', element: S(<ServiceDesk />) },
      { path: '/library', element: S(<Library />) },
      { path: '/clients/:id/:screen', element: S(<ClientRoute />) },
      { path: '/clients/:id', element: S(<ClientRoute />) },
      { path: '*', element: <Navigate to="/home" replace /> },
    ],
  },
]);

initAuth().then((state) => {
  if (state === 'redirecting') return;
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <QueryClientProvider client={qc}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </StrictMode>,
  );
});
