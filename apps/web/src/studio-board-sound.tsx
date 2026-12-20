import { useEffect, useState } from 'react';
import type { StudioBoard, StudioKit } from '@docengine/core';
import { music } from './studio-treatment.ts';
import { voices } from './studio-wizard-data.ts';
import './studio-board-sound.css';

type Voice = StudioKit['voice'];
export const accents = { auto: 'Device default', 'en-AU': 'Australian', 'en-GB': 'British', 'en-US': 'American', 'en-IN': 'Indian' };
export const speeds = { relaxed: 'Relaxed', natural: 'Natural', energetic: 'Energetic' };
export const effects = { off: 'None', chime: 'Bell chime', tap: 'Soft tap', sweep: 'Rising sweep' };
const rates = { relaxed: .84, natural: 1, energetic: 1.18 };
const locale = (lang: string) => lang.replaceAll('_', '-').toLowerCase();

/** Never leave voice selection to the browser. Its default could use remote synthesis. */
export function localNarrator(synth: Pick<SpeechSynthesis, 'getVoices'> | undefined, accent: StudioBoard['accent']) {
  try {
    const local = synth?.getVoices().filter(v => v.localService === true && /^en(?:[-_]|$)/i.test(v.lang)) ?? [];
    return local.find(v => locale(v.lang) === locale(accent)) ?? local.find(v => v.default) ?? local[0];
  } catch { return undefined; }
}

export function remainingWords(line: string, offset: number) {
  // Treat all customer text as plain text, even on engines that recognise speech markup.
  const words = line.replace(/[<>]/g, ' ').trim().split(/\s+/);
  return words.slice(Math.floor(words.length * offset / 10)).join(' ');
}

type Cue = { start: number; length: number; hz: number; end: number; level: number; wave: OscillatorType; attack: number };

/** Each scene has ten seconds of original synthetic cues. Seeking skips past accents. */
export function scoreCues(board: Pick<StudioBoard, 'score' | 'sfx' | 'mix'>, scene: number, offset: number) {
  const cues: Cue[] = [];
  const tone = (start: number, duration: number, hz: number, level: number, wave: OscillatorType = 'sine', attack = .02, end = hz) => {
    const at = Math.max(start, offset);
    const length = Math.min(start + duration, 10) - at;
    if (length > .02) cues.push({ start: at - offset, length, hz, end, level, wave, attack });
  };
  // The first animation frame of a new scene often arrives a few milliseconds late.
  if (offset < .08) {
    if (board.sfx === 'chime') {
      tone(0, 1.1, 660, .052);
      tone(.14, .85, 988, .034);
    } else if (board.sfx === 'tap') tone(0, .15, 180, .085, 'sine', .005, 65);
    else if (board.sfx === 'sweep') tone(0, .58, 164, .045, 'triangle', .25, 660);
  }
  if (board.score === 'quiet' || !board.mix) return cues;
  const level = Math.min(board.mix, 100) / 100;
  const root = [146.83, 110, 130.81][scene] ?? 146.83;
  if (board.score === 'pulse' || board.score === 'piano') {
    const pulse = board.score === 'pulse';
    const pattern = pulse ? [1, 2, 1.5, 2.5] : [2, 3, 3.75, 4, 3, 2.5, 1.5, 2];
    for (let beat = 0; beat < (pulse ? 20 : 12); beat++) {
      tone(beat * (pulse ? .5 : .8), pulse ? .31 : 1.25, root * pattern[beat % pattern.length]!,
        level * .082, 'triangle', pulse ? .04 : .012);
    }
  } else {
    const strings = board.score === 'strings';
    for (const start of [0, 2.5, 5, 7.5]) {
      const base = root * (start < 5 ? 1 : 1.125);
      for (const ratio of [1, 1.5, strings ? 2.5 : 2]) {
        tone(start, 3.1, base * ratio, level * .036, strings ? 'triangle' : 'sine', strings ? .45 : 1.2);
      }
    }
  }
  return cues;
}

function schedule(ctx: AudioContext, cue: Cue) {
  const node = ctx.createOscillator();
  const envelope = ctx.createGain();
  const start = ctx.currentTime + cue.start;
  const end = start + cue.length;
  node.type = cue.wave;
  node.frequency.setValueAtTime(cue.hz, start);
  node.frequency.exponentialRampToValueAtTime(cue.end, end);
  envelope.gain.setValueAtTime(0, start);
  envelope.gain.linearRampToValueAtTime(cue.level, start + Math.min(cue.attack, cue.length / 2));
  envelope.gain.exponentialRampToValueAtTime(.0001, end);
  node.connect(envelope).connect(ctx.destination);
  node.start(start);
  node.stop(end);
}

// Only one desk or player may audition at a time. A stale cleanup must not stop another desk.
let stopActive: (() => void) | undefined;
const musicIssue = 'This browser could not play the soundtrack.';
const voiceIssue = 'Install an English voice on your device to preview narration.';
const speech = () => {
  try { return window.speechSynthesis; } catch { return undefined; }
};

export function createBoardAudio(setPlaying: (value: boolean) => void, setNotice: (text: string) => void) {
  let own: (() => void) | undefined;
  function stop() { own?.(); setNotice(''); }
  function play(board: StudioBoard, kit: StudioKit, scene: number, offsetSeconds: number) {
    stopActive?.();
    setNotice('');
    const line = board.scenes[scene];
    if (!line || !Number.isFinite(offsetSeconds) || offsetSeconds < 0 || offsetSeconds >= 10 || document.hidden) return;
    let ctx: AudioContext | undefined;
    let utterance: SpeechSynthesisUtterance | undefined;
    const synth = speech();
    function finish() {
      if (own !== finish) return;
      own = undefined;
      if (stopActive === finish) stopActive = undefined;
      clearTimeout(timer);
      if (utterance) {
        utterance.onend = utterance.onerror = null;
        try { synth?.cancel(); } catch { /* A restricted browser may refuse speech controls. */ }
      }
      if (ctx) void ctx.close().catch(() => {});
      setPlaying(false);
    }
    const timer = window.setTimeout(finish, (10 - offsetSeconds) * 1000);
    own = stopActive = finish;
    const cues = scoreCues(board, scene, offsetSeconds);
    if (cues.length) {
      try {
        ctx = new AudioContext();
        const context = ctx;
        for (const cue of cues) schedule(context, cue);
        void context.resume().catch(() => {
          if (own !== finish) return;
          setNotice(musicIssue);
          if (!utterance) finish();
        });
      } catch {
        if (ctx) void ctx.close().catch(() => {});
        ctx = undefined;
        setNotice(musicIssue);
      }
    }
    const words = remainingWords(line.narration, offsetSeconds);
    const voice = localNarrator(synth, board.accent);
    if (words && synth && voice) {
      try {
        const message = new SpeechSynthesisUtterance(words);
        message.voice = voice;
        if (message.voice !== voice) throw Error('No assigned device voice');
        message.lang = voice.lang;
        message.rate = voices[kit.voice].rate * rates[board.speed];
        message.pitch = voices[kit.voice].pitch;
        message.volume = .78;
        function ended(failed: boolean) {
          if (own !== finish) return;
          utterance = undefined;
          if (failed) setNotice('Device narration is unavailable. Try a different installed English voice.');
          if (!ctx) finish();
        }
        message.onend = () => ended(false);
        message.onerror = () => ended(true);
        utterance = message;
        synth.speak(message);
      } catch {
        utterance = undefined;
        setNotice('Device narration is unavailable.');
      }
    } else if (words) setNotice(voiceIssue);
    if (!ctx && !utterance) {
      if (!words && !cues.length) setNotice('Add narration, choose a sound effect or turn up the music.');
      finish();
    } else if (own === finish) setPlaying(true);
  }
  return { play, stop };
}

export function useBoardAudio() {
  const [playing, setPlaying] = useState(false);
  const [notice, setNotice] = useState('');
  const [{ play, stop }] = useState(() => createBoardAudio(setPlaying, setNotice));
  useEffect(() => {
    const hide = () => { if (document.hidden) stop(); };
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', stop);
    return () => {
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('pagehide', stop);
      stop();
    };
  }, [stop]);

  return { play, stop, playing, notice };
}

export function SoundDesk({ board, kit, scene, onChange, onVoice }: {
  board: StudioBoard; kit: StudioKit; scene: number;
  onChange: (patch: Partial<StudioBoard>) => void; onVoice: (voice: Voice) => void;
}) {
  const { play, stop, playing, notice } = useBoardAudio();
  const [available, setAvailable] = useState<string>();
  const text = board.scenes[scene]?.narration.trim();
  const hasBacking = board.sfx !== 'off' || (board.mix > 0 && board.score !== 'quiet');
  useEffect(() => {
    const synth = speech();
    const check = () => setAvailable(localNarrator(synth, board.accent)?.lang);
    check();
    synth?.addEventListener?.('voiceschanged', check);
    return () => synth?.removeEventListener?.('voiceschanged', check);
  }, [board.accent]);
  useEffect(() => { stop(); }, [scene, text, kit.voice, board.accent, board.speed, board.score, board.mix, board.sfx, stop]);
  return <section className="board-sound" aria-label="Sound desk">
    <fieldset>
      <legend>Narrator style</legend>
      <div className="sound-voices">
        {(Object.keys(voices) as Voice[]).map(key =>
          <button type="button" key={key} aria-pressed={kit.voice === key} onClick={() => onVoice(key)}>
            <strong>{voices[key].label}</strong><span>{voices[key].detail}</span>
          </button>)}
      </div>
    </fieldset>
    <div className="sound-pair">
      <label>Accent<select value={board.accent} onChange={e => onChange({ accent: e.target.value as StudioBoard['accent'] })}>
        {Object.entries(accents).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select></label>
      <label>Delivery<select value={board.speed} onChange={e => onChange({ speed: e.target.value as StudioBoard['speed'] })}>
        {Object.entries(speeds).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select></label>
    </div>
    <div className="sound-pair">
      <label>Soundtrack<select value={board.score} onChange={e => onChange({ score: e.target.value as StudioBoard['score'] })}>
        {Object.entries(music).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select></label>
      <label>Scene intro effect<select value={board.sfx} onChange={e => onChange({ sfx: e.target.value as StudioBoard['sfx'] })}>
        {Object.entries(effects).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select></label>
    </div>
    <label className="sound-mix">Music level
      <span aria-hidden="true">{board.score === 'quiet' ? 'Off' : board.mix + '%'}</span>
      <input aria-label="Music level" type="range" min="0" max="100" value={board.mix} disabled={board.score === 'quiet'}
        aria-valuetext={board.score === 'quiet' ? 'Off' : board.mix + '%'} onChange={e => onChange({ mix: e.currentTarget.valueAsNumber })} />
    </label>
    <div className="sound-monitor">
      <button type="button" onClick={() => playing ? stop() : play(board, kit, scene, 0)} disabled={!hasBacking && !(text && available)}>
        <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
          <path d={playing ? 'M3 3h10v10H3z' : 'M4 1l10 7-10 7z'} />
        </svg>
        {playing ? 'Stop preview' : 'Listen to scene ' + (scene + 1)}
      </button>
      <span>10 seconds · Local preview</span>
    </div>
    <p role="status">{notice || (!text ? 'Write narration in this scene to hear it with the music.' :
      !available ? voiceIssue :
      board.accent !== 'auto' && locale(available) !== locale(board.accent)
        ? 'The selected accent is unavailable here. This preview uses the installed ' + available + ' voice.'
        : 'Preview uses an installed ' + available + ' voice.')} Music and effects are synthetic examples.</p>
  </section>;
}
