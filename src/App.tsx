import { useMemo, useState } from 'react';
import { SolverView } from './components/SolverView';
import { PlayView } from './components/PlayView';
import { LearnView } from './components/LearnView';
import { BotsView } from './components/BotsView';
import { DrillsView } from './components/DrillsView';
import { DailyView } from './components/DailyView';
import { useTheme } from './lib/useTheme';
import { InstallButton } from './components/InstallButton';
import { StatsView } from './components/StatsView';
import { StudyView } from './components/StudyView';
import { ProfileGate } from './components/ProfileGate';
import { activateProfile, getActiveProfileId, initProfileScope, listProfiles } from './lib/profiles';
import { Cloud, useCloud } from './lib/useCloud';

type Tab = 'daily' | 'learn' | 'study' | 'drills' | 'solver' | 'bots' | 'play' | 'stats';

const TABS: { id: Tab; label: string }[] = [
  { id: 'daily', label: 'Daily' },
  { id: 'learn', label: 'Learn' },
  { id: 'study', label: 'Study' },
  { id: 'drills', label: 'Drills' },
  { id: 'solver', label: 'Solver' },
  { id: 'bots', label: 'Bots' },
  { id: 'play', label: 'Play' },
  { id: 'stats', label: 'Stats' },
];

export default function App() {
  // Resolve the stored profile before any child reads scoped storage.
  const [profileId, setProfileId] = useState<string | null>(() => initProfileScope());
  // Bumped when a cloud pull changes local data, so everything re-reads it.
  const [cloudEpoch, setCloudEpoch] = useState(0);

  if (!profileId) return <ProfileGate onPick={setProfileId} />;
  // Remount everything on profile switch so all persisted state re-reads.
  return (
    <Trainer
      key={`${profileId}:${cloudEpoch}`}
      profileId={profileId}
      onRemoteApplied={() => setCloudEpoch((e) => e + 1)}
      onSwitch={() => {
        activateProfile(null);
        setProfileId(null);
      }}
    />
  );
}

function CloudChip({ cloud, onSignIn }: { cloud: Cloud; onSignIn: () => void }) {
  if (!cloud.enabled) return null;
  if (cloud.status === 'signedOut' || cloud.status === 'disabled') {
    return (
      <button className="cloud-chip" onClick={onSignIn} title="Sign in to sync your progress across devices">
        Sign in
      </button>
    );
  }
  const label = cloud.status === 'syncing' ? 'syncing…' : cloud.status === 'offline' ? 'offline' : 'synced';
  return (
    <button
      className={`cloud-chip on ${cloud.status}`}
      title={`${cloud.email ?? 'Signed in'} — click to sign out`}
      onClick={() => {
        if (confirm('Sign out? Your progress stays on this device and in the cloud.')) void cloud.signOut();
      }}
    >
      {label}
    </button>
  );
}

function Trainer({
  profileId,
  onSwitch,
  onRemoteApplied,
}: {
  profileId: string;
  onSwitch: () => void;
  onRemoteApplied: () => void;
}) {
  const [tab, setTab] = useState<Tab>(() => 'daily');
  const me = useMemo(() => listProfiles().find((p) => p.id === getActiveProfileId()), []);
  const { theme, toggle } = useTheme();
  const cloud = useCloud(profileId, onRemoteApplied);
  const [playBot, setPlayBot] = useState<string | null>(null);

  const goPlay = (botId: string) => {
    setPlayBot(botId);
    setTab('play');
  };

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <h1>Poker Lab</h1>
        </div>
        <nav className="tabs">
          {TABS.map((t) => (
            <button key={t.id} className={tab === t.id ? 'active' : ''} onClick={() => setTab(t.id)}>
              {t.label}
            </button>
          ))}
          <CloudChip cloud={cloud} onSignIn={onSwitch} />
          {me && (
            <button className="who" onClick={onSwitch} title="Switch player">
              <span className="who-name">{me.name}</span>
            </button>
          )}
          <InstallButton />
          <button
            className="theme-toggle"
            onClick={toggle}
            title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            aria-label="Toggle color theme"
          >
            {theme === 'dark' ? 'Light' : 'Dark'}
          </button>
        </nav>
      </header>

      <main>
        {tab === 'daily' && <DailyView onGoDrills={() => setTab('drills')} />}
        {tab === 'learn' && <LearnView />}
        {tab === 'study' && <StudyView />}
        {tab === 'drills' && <DrillsView />}
        {tab === 'solver' && <SolverView />}
        {tab === 'bots' && <BotsView onPlay={goPlay} />}
        {tab === 'play' && <PlayView initialBotId={playBot} />}
        {tab === 'stats' && <StatsView />}
      </main>

      <footer className="footer">
        <span>Built for study. Ranges are solver-derived references, not a live solver.</span>
      </footer>
    </div>
  );
}
