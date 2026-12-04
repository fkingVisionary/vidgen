import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode, lazy, type ComponentType } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router';
import { Layout } from './components/Layout.tsx';
import './index.css';

/** Each page is its own chunk, loaded the first time it is opened (the shell shows a quiet "Loading…" meanwhile). */
const page = <K extends string>(load: () => Promise<Record<K, ComponentType>>, name: K) => lazy(() => load().then((m) => ({ default: m[name] })));

const InboxPage = page(() => import('./pages/InboxPage.tsx'), 'InboxPage');
const MakingPage = page(() => import('./pages/MakingPage.tsx'), 'MakingPage');
const MoneyPage = page(() => import('./pages/MoneyPage.tsx'), 'MoneyPage');
const MorePage = page(() => import('./pages/MorePage.tsx'), 'MorePage');
const SystemPage = page(() => import('./pages/MorePage.tsx'), 'SystemPage');
const ProjectsPage = page(() => import('./pages/ProjectsPage.tsx'), 'ProjectsPage');
const ProjectPage = page(() => import('./pages/ProjectPage.tsx'), 'ProjectPage');
const ResearchPage = page(() => import('./pages/ResearchPage.tsx'), 'ResearchPage');
const StoryPage = page(() => import('./pages/StoryPage.tsx'), 'StoryPage');
const ScriptPage = page(() => import('./pages/ScriptPage.tsx'), 'ScriptPage');
const VoicePage = page(() => import('./pages/VoicePage.tsx'), 'VoicePage');
const StoryboardPage = page(() => import('./pages/StoryboardPage.tsx'), 'StoryboardPage');
const AnimationPage = page(() => import('./pages/AnimationPage.tsx'), 'AnimationPage');
const ChannelsPage = page(() => import('./pages/ChannelsPage.tsx'), 'ChannelsPage');
const ChannelPage = page(() => import('./pages/ChannelPage.tsx'), 'ChannelPage');
const WritingPage = page(() => import('./pages/WritingPage.tsx'), 'WritingPage');
const VoiceProfilesPage = page(() => import('./pages/VoiceProfilesPage.tsx'), 'VoiceProfilesPage');
const VisualProfilesPage = page(() => import('./pages/VisualProfilesPage.tsx'), 'VisualProfilesPage');

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: true } } });

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <Layout>
          <Routes>
            {/* Home: what needs you. Today the inbox as it was; the Needs-you queue replaces it later. */}
            <Route path="/" element={<InboxPage />} />
            <Route path="/inbox" element={<Navigate to="/" replace />} />
            <Route path="/making" element={<MakingPage />} />
            <Route path="/money" element={<MoneyPage />} />
            <Route path="/more" element={<MorePage />} />
            <Route path="/more/system" element={<SystemPage />} />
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
            <Route path="/writing" element={<WritingPage />} />
            <Route path="/voice-profiles" element={<VoiceProfilesPage />} />
            <Route path="/voice-profiles/:id" element={<VoiceProfilesPage />} />
            <Route path="/visual-profiles" element={<VisualProfilesPage />} />
            <Route path="/visual-profiles/:id" element={<VisualProfilesPage />} />
            <Route path="*" element={<p className="text-stone-500">Page not found.</p>} />
          </Routes>
        </Layout>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
