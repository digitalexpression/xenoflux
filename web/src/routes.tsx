import { Link, Navigate, type RouteObject } from 'react-router';
import { Page, PageTitle } from './components/layout';
import { NativeSessions } from './pages/NativeSessions';
import { CopyPreview } from './pages/CopyPreview';
import { Export } from './pages/Export';
import { Landing } from './pages/Landing';
import { OpenSaved } from './pages/OpenSaved';
import { Profiles } from './pages/Profiles';
import { Reviews } from './pages/Reviews';
import { RunNew, RunProgress, RunReview } from './pages/Runs';
import { Activity } from './pages/Activity';
import { ProfileSetup } from './pages/ProfileSetup';
import { SetupComparison } from './pages/SetupComparison';
import { SkillDetail } from './pages/SkillDetail';

function NotFound() {
  return (
    <Page current={null} title="Not found">
      <PageTitle title="This page doesn’t exist" subtitle="The link may be from an older version of Xenoflux." />
      <div><Link className="btn" to="/comparisons">Go to Comparisons</Link></div>
    </Page>
  );
}

// Expose the local product screens and keep Recent links on these routes.
export const routes: RouteObject[] = [
  // The hub lives at /comparisons; the bare origin and older links land there.
  { path: '/', element: <Navigate to="/comparisons" replace /> },
  { path: '/comparisons', element: <Landing /> },
  { path: '/setup', element: <Navigate to="/profiles" replace /> },
  { path: '/profiles', element: <Profiles /> },
  { path: '/profiles/new', element: <CopyPreview mode="create" /> },
  { path: '/profiles/:name/setup', element: <ProfileSetup /> },
  { path: '/profiles/:name/copy', element: <CopyPreview mode="copy" /> },
  { path: '/compare/setups', element: <SetupComparison /> },
  { path: '/compare/setups/skills/:skill', element: <SkillDetail /> },
  { path: '/compare/sessions/native', element: <NativeSessions /> },
  { path: '/compare/sessions', lazy: async () => ({ Component: (await import('./pages/ChooseSessions')).ChooseSessions }) },
  { path: '/sessions/native', element: <NativeSessions inspect /> },
  { path: '/sessions/:ref', lazy: async () => ({ Component: (await import('./pages/Session')).Session }) },
  { path: '/sessions', lazy: async () => ({ Component: (await import('./pages/BrowseSessions')).BrowseSessions }) },
  { path: '/reports/open', element: <OpenSaved /> },
  { path: '/reports/:ref', lazy: async () => ({ Component: (await import('./pages/Report')).Report }) },
  { path: '/reports/:ref/export', element: <Export /> },
  { path: '/reports/:ref/reviews', element: <Reviews /> },
  { path: '/runs/new', element: <RunNew /> },
  { path: '/activity', element: <Activity /> },
  { path: '/runs/new/review', element: <RunReview /> },
  { path: '/runs/:id', element: <RunProgress /> },
  { path: '*', element: <NotFound /> },
];
