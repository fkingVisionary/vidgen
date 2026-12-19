import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode, Suspense, lazy, type ComponentType } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router';
import { CreatorShell } from './studio-creator-shell.tsx';
import { StudioSession, useStudioSession } from './studio-account.tsx';
import { Layout, PageLoading } from './components/Layout.tsx';
import './index.css';
import './studio-theme.css';
import { hasOwnerDashboard } from './studio-navigation.tsx';

/**
 * Each page is its own chunk, loaded the first time it is opened (the new tab is marked at once, and the page's place
 * shows a thin moving line under the header and "Loading…" meanwhile). A chunk that cannot be fetched (a deploy replaced it) fails into the shell's error boundary, which
 * reloads once.
 */
const page = <K extends string>(load: () => Promise<Record<K, ComponentType>>, name: K) => lazy(() => load().then((m) => ({ default: m[name] })));

const loadInbox = () => import('./pages/InboxPage.tsx');
const loadMaking = () => import('./pages/MakingPage.tsx');
const loadMoney = () => import('./pages/MoneyPage.tsx');
const loadMore = () => import('./pages/MorePage.tsx');
const loadChannels = () => import('./pages/ChannelsPage.tsx');

const OperationsPage = page(() => import('./pages/OperationsPage.tsx'), 'OperationsPage');
const TeamPage = page(() => import('./pages/TeamPage.tsx'), 'TeamPage');
const OrdersPage = page(() => import('./pages/OrdersPage.tsx'), 'OrdersPage');
const StudioGrowth = page(() => import('./studio-growth.tsx'), 'StudioGrowth');
const StudioCommand = page(() => import('./studio-command.tsx'), 'StudioCommand');
const StudioAudience = page(() => import('./studio-audience.tsx'), 'StudioAudience');
const StudioReadiness = page(() => import('./studio-readiness.tsx'), 'StudioReadiness');
const StudioEpisode = page(() => import('./studio-episode.tsx'), 'StudioEpisode');
const StudioEconomics = page(() => import('./studio-economics.tsx'), 'StudioEconomics');
const StudioBenchmark = page(() => import('./studio-benchmark.tsx'), 'StudioBenchmark');
const BillingPage = page(() => import('./pages/BillingPage.tsx'), 'BillingPage');
const ReviewPage = page(() => import('./pages/ReviewPage.tsx'), 'ReviewPage');
const InboxPage = page(loadInbox, 'InboxPage');
const MakingPage = page(loadMaking, 'MakingPage');
const MoneyPage = page(loadMoney, 'MoneyPage');
const MorePage = page(loadMore, 'MorePage');
const SystemPage = page(loadMore, 'SystemPage');
const ActivityPage = page(() => import('./pages/ActivityPage.tsx'), 'ActivityPage');
const ProjectsPage = page(() => import('./pages/ProjectsPage.tsx'), 'ProjectsPage');
const ProjectPage = page(() => import('./pages/ProjectPage.tsx'), 'ProjectPage');
const ResearchPage = page(() => import('./pages/ResearchPage.tsx'), 'ResearchPage');
const StoryPage = page(() => import('./pages/StoryPage.tsx'), 'StoryPage');
const ScriptPage = page(() => import('./pages/ScriptPage.tsx'), 'ScriptPage');
const VoicePage = page(() => import('./pages/VoicePage.tsx'), 'VoicePage');
const StoryboardPage = page(() => import('./pages/StoryboardPage.tsx'), 'StoryboardPage');
const AnimationPage = page(() => import('./pages/AnimationPage.tsx'), 'AnimationPage');
const ChannelsPage = page(loadChannels, 'ChannelsPage');
const ChannelPage = page(() => import('./pages/ChannelPage.tsx'), 'ChannelPage');
const WritingPage = page(() => import('./pages/WritingPage.tsx'), 'WritingPage');
const VoiceProfilesPage = page(() => import('./pages/VoiceProfilesPage.tsx'), 'VoiceProfilesPage');
const VisualProfilesPage = page(() => import('./pages/VisualProfilesPage.tsx'), 'VisualProfilesPage');
const NewVideoPage = page(() => import('./pages/NewVideoPage.tsx'), 'NewVideoPage');
const EpisodePage = page(() => import('./pages/EpisodePage.tsx'), 'EpisodePage');

/** Once the first page is up, fetch the five tabs' code while the browser is idle, so a tap on a tab is quick. */
function preloadTabs() {
  for (const load of [loadInbox, loadMaking, loadChannels, loadMoney, loadMore]) load().catch(() => undefined);
}
if ('requestIdleCallback' in window) window.requestIdleCallback(preloadTabs, { timeout: 5_000 });
else setTimeout(preloadTabs, 2_000);

/** The old Inbox address opens Home, keeping any query and part (#…) of the link. */
function ToHome() {
  const { search, hash } = useLocation();
  return <Navigate to={{ pathname: '/', search, hash }} replace />;
}

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: true } } });

function StudioRoutes() {
  const { workspace } = useStudioSession();
  return workspace.kind === 'customer' ? <div className="studio-theme"><WorkspaceRoutes /></div> : <WorkspaceRoutes />;
}

function WorkspaceRoutes() {
  const session = useStudioSession();
  const { user, workspace, logout } = session;
  const ownerDashboard = hasOwnerDashboard(session);
  const { search, hash } = useLocation();
  const billing = workspace.billing === 'sandbox' || workspace.billing === 'stripe_test';
  if (user?.role === 'CLIENT') return (
    <CreatorShell>
      <Suspense fallback={<PageLoading />}>
        <Routes>
          <Route path="/orders" element={<OrdersPage />} />
          <Route path="/billing" element={<BillingPage />} />
          <Route path="*" element={<Navigate to="/orders" replace />} />
        </Routes>
      </Suspense>
    </CreatorShell>
  );
  if (user?.role === 'REVIEWER') return (
    <div className="mx-auto max-w-5xl space-y-5 p-4">
      <header className="flex items-center justify-between gap-4 border-b border-stone-200 pb-3">
        <strong className="min-w-0 truncate">{workspace.name}</strong>
        <button type="button" onClick={logout} className="min-h-11 shrink-0 px-3 text-sm font-semibold">Sign out</button>
      </header>
      <Suspense fallback={<PageLoading />}>
        <Routes>
          <Route path="/reviews" element={<ReviewPage />} />
          <Route path="*" element={<Navigate to="/reviews" replace />} />
        </Routes>
      </Suspense>
    </div>
  );
  return (
    <Layout>
      <Routes>
        {/* Home: what needs you (the Needs-you queue), then the ideas and videos its Gate 1 and Gate 2 cards open. */}
        <Route path="/" element={ownerDashboard ? <Navigate to={{ pathname: '/command', search, hash }} replace /> : <InboxPage />} />
        <Route path="/inbox" element={ownerDashboard ? <InboxPage /> : <ToHome />} />
        <Route path="/making" element={<MakingPage />} />
        {/* New video (SW-028): the sheet, and an episode's page while its stories are picked and once it is made. */}
        <Route path="/new" element={<NewVideoPage />} />
        <Route path="/episodes/:id" element={<EpisodePage />} />
        {user?.role === 'OWNER' && <Route path="/audience" element={<StudioAudience />} />}
        {billing && user?.role === 'OWNER' && <Route path="/orders" element={<OrdersPage />} />}
        {ownerDashboard && <>
          <Route path="/command" element={<StudioCommand />} />
          <Route path="/benchmark" element={<StudioBenchmark />} />
          <Route path="/readiness" element={<StudioReadiness />} />
          <Route path="/episode-qa" element={<StudioEpisode />} />
          <Route path="/economics" element={<StudioEconomics />} />
        </>}
        {workspace.storefront && billing && user?.role === 'OWNER' && <Route path="/growth" element={<StudioGrowth />} />}
        {billing && user?.role === 'OWNER' && <Route path="/billing" element={<BillingPage />} />}
        <Route path="/operations" element={<OperationsPage />} />
        {user?.role === 'OWNER' && <Route path="/team" element={<TeamPage />} />}
        <Route path="/reviews" element={<ReviewPage />} />
        <Route path="/money" element={<MoneyPage />} />
        <Route path="/more" element={<MorePage />} />
        <Route path="/more/system" element={<SystemPage />} />
        <Route path="/more/activity" element={<ActivityPage />} />
        <Route path="/projects" element={<ProjectsPage />} />
        <Route path="/projects/:id" element={<ProjectPage />} />
        <Route path="/projects/:id/research" element={<ResearchPage />} />
        <Route path="/projects/:id/story" element={<StoryPage />} />
        <Route path="/projects/:id/script" element={<ScriptPage />} />
        <Route path="/projects/:id/voice" element={<VoicePage />} />
        <Route path="/projects/:id/storyboard" element={<StoryboardPage />} />
        <Route path="/projects/:id/animation" element={<AnimationPage />} />
        <Route path="/channels" element={<ChannelsPage />} />
        <Route path="/channels/:ref" element={<ChannelPage />} />
        {[page(() => import('./pages/SamplePage.tsx'), 'SamplePage')].map((SamplePage) => <Route key="sample" path="/channels/:ref/sample" element={<SamplePage />} />)}
        {[page(() => import('./pages/ModelsPage.tsx'), 'ModelsPage')].map((ModelsPage) => <Route key="models" path="/channels/:ref/models" element={<ModelsPage />} />)}
        <Route path="/writing" element={<WritingPage />} />
        <Route path="/voice-profiles" element={<VoiceProfilesPage />} />
        <Route path="/voice-profiles/:id" element={<VoiceProfilesPage />} />
        <Route path="/visual-profiles" element={<VisualProfilesPage />} />
        <Route path="/visual-profiles/:id" element={<VisualProfilesPage />} />
        <Route path="*" element={<p className="text-stone-500">Page not found.</p>} />
      </Routes>
    </Layout>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <StudioSession>
        <BrowserRouter>
          <StudioRoutes />
        </BrowserRouter>
      </StudioSession>
    </QueryClientProvider>
  </StrictMode>,
);
