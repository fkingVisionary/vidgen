import { useEffect, useId, useState } from 'react';
import { StoryboardFrame } from './studio-reel-art.tsx';
import './studio-reel.css';

const films = [
  {
    scene: 'coast', title: 'The Last Keeper', genre: 'History',
    topic: 'How lighthouse keepers guided ships before automation',
    script: 'Before the lamps switched on by themselves, someone climbed those stairs every evening. At sunset, the keeper began a night of watching the sea.',
    shot: 'The beam cuts through the dusk. Across the water, a lone sail approaches the headland.',
  },
  {
    scene: 'desert', title: 'The Salt Road', genre: 'Trade',
    topic: 'How trade in salt connected cities across the Sahara',
    script: 'For the traders crossing the Sahara, a salt mine was only the beginning. The nearest market could be weeks away.',
    shot: 'A caravan moves along the ridge. The setting sun reveals the towers of a distant city.',
  },
  {
    scene: 'ocean', title: 'Under the Ice', genre: 'Nature',
    topic: 'How whales navigate a changing world beneath the ice',
    script: 'Below the ice, a calf swims close to its mother. They can cross entire oceans, but both must return to the surface for air.',
    shot: 'Light spills through an opening in the ice. A mother and calf glide past a shoal of fish.',
  },
] as const;

export function StudioReel({ onChoose }: { onChoose: (topic: string) => void }) {
  const [film, select] = useState<(typeof films)[number]>(films[0]);
  const [state, setState] = useState<'paused' | 'playing' | 'ended'>('paused');
  const [take, setTake] = useState(0);
  const paper = 'paper' + useId().replace(/[^A-Za-z0-9_-]/g, '');
  const playing = state === 'playing';
  const action = playing ? 'Pause' : state === 'ended' ? 'Replay' : 'Play';

  useEffect(() => {
    function pause() {
      if (document.hidden) setState(current => current === 'playing' ? 'paused' : current);
    }
    document.addEventListener('visibilitychange', pause);
    return () => document.removeEventListener('visibilitychange', pause);
  }, []);

  function toggle() {
    if (state === 'ended') setTake(take + 1);
    setState(playing ? 'paused' : 'playing');
  }

  return (
    <section className="studio-reel" aria-label="Illustrated concept reel">
      <div className="reel-screen" data-playing={playing}>
        <div key={film.scene + take}>
          <StoryboardFrame scene={film.scene}/>
          <span className="reel-track" aria-hidden="true">
            <span onAnimationEnd={() => setState('ended')}/>
          </span>
        </div>
        <svg className="reel-grain" aria-hidden="true" width="100%" height="100%">
          <filter id={paper + 'noise'}><feTurbulence type="fractalNoise" baseFrequency=".65" numOctaves="3" stitchTiles="stitch"/></filter>
          <pattern id={paper} width="120" height="120" patternUnits="userSpaceOnUse">
            <rect width="120" height="120" filter={`url(#${paper}noise)`}/>
          </pattern>
          <rect width="100%" height="100%" fill={`url(#${paper})`}/>
        </svg>
        <span className="reel-label">Concept reel</span>
        <button className="reel-play" type="button" onClick={toggle}
          aria-label={action + ' silent concept for ' + film.title} aria-description={film.shot}>
          <span>
            <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true" fill="currentColor">
              {state === 'ended'
                ? <path d="M3 3v6h6M3 9a7 7 0 1 1 1.5 6" stroke="currentColor" strokeWidth="2" fill="none"/>
                : <path d={playing ? 'M4 3h4v14H4zm8 0h4v14h-4z' : 'M5 2l13 8-13 8z'}/>}
            </svg>
          </span>
          <strong>{film.title}</strong>
          <small>00:10</small>
        </button>
      </div>
      <div className="reel-choices" role="group" aria-label="Choose a concept">
        {films.map((example, i) => <button key={example.scene} type="button"
          aria-pressed={example === film}
          onClick={() => {
            if (example === film) return;
            select(example);
            setState('paused');
          }}>
          <span>0{i+1}</span> {example.genre}
        </button>)}
      </div>
      <details>
        <summary>From script to scene <span aria-hidden="true">+</span></summary>
        <div>
          <p><strong>Script</strong> “{film.script}”</p>
          <p><strong>Direction</strong> {film.shot}</p>
          <button type="button" onClick={() => onChoose(film.topic)}>
            Use this topic
            <svg aria-hidden="true" width="18" height="18" viewBox="0 0 20 20" stroke="currentColor" fill="none" strokeWidth="1.6">
              <path d="M3 10h14m-6-6 6 6-6 6"/>
            </svg>
          </button>
        </div>
      </details>
    </section>
  );
}
