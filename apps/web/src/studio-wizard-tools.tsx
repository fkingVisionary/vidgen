import { useEffect, useRef, useState } from 'react';
import type { StudioKit } from '@docengine/core';
import { browserModel, outline, scriptLimit, topicIdeas, voices, writeLocally, type Draft } from './studio-wizard-data.ts';

type Voice = StudioKit['voice'];
type SpeechState = { ready: boolean; local: SpeechSynthesisVoice | undefined };
const passage = 'Before the sun came up, a single light appeared on the horizon. The first boat had finally come home.';

export function deviceVoice(synth?: Pick<SpeechSynthesis, 'getVoices'>) {
  try {
    const local = synth?.getVoices().filter(v => v.localService && /^en(?:[-_]|$)/i.test(v.lang)) ?? [];
    return local.find(v => v.default) ?? local[0];
  } catch {
    // Some browsers expose speechSynthesis but restrict access to voice information.
    return undefined;
  }
}

export function Narrators({ selected, choose }: { selected: Voice; choose: (voice: Voice) => void }) {
  const [speech, setSpeech] = useState<SpeechState>({ ready: false, local: undefined });
  const current = useRef<SpeechSynthesisUtterance | null>(null);
  const [listening, setListening] = useState<Voice | null>(null);
  const [notice, setNotice] = useState('');
  useEffect(() => {
    const synth = window.speechSynthesis;
    function read() {
      setSpeech({ ready: true, local: deviceVoice(synth) });
    }
    read();
    synth?.addEventListener('voiceschanged', read);
    return () => {
      synth?.removeEventListener('voiceschanged', read);
      if (current.current) { current.current = null; synth?.cancel(); }
    };
  }, []);
  function listen(key: Voice) {
    const synth = window.speechSynthesis;
    if (!synth || !speech.local) return;
    setNotice('');
    if (current.current) {
      current.current = null;
      synth.cancel();
      setListening(null);
      if (key === listening) return;
    }
    try {
      const sample = new SpeechSynthesisUtterance(passage);
      sample.voice = speech.local;
      sample.lang = speech.local.lang;
      sample.pitch = voices[key].pitch;
      sample.rate = voices[key].rate;
      sample.volume = 0.75;
      const done = (error: boolean) => {
        if (current.current !== sample) return;
        current.current = null;
        setListening(null);
        if (error) setNotice('The device could not play the sample. You can still choose a direction.');
      };
      sample.onend = () => done(false);
      sample.onerror = () => done(true);
      current.current = sample;
      setListening(key);
      synth.speak(sample);
    } catch {
      current.current = null;
      setListening(null);
      setNotice('Voice playback is unavailable on this device.');
    }
  }
  return <>
    <div className="sw-voices">
      {(Object.keys(voices) as Voice[]).map(key => (
        <div className="sw-voice" key={key} data-picked={key === selected}>
          <button type="button" aria-pressed={key === selected} onClick={() => choose(key)}>
            <span className="sw-dot"/><span><strong>{voices[key].label}</strong><small>{voices[key].detail}</small></span>
          </button>
          <svg viewBox="0 0 122 32" width="122" height="32" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true">
            {Array.from({ length: 24 }, (_, i) => {
              const h = Math.abs(Math.sin((i + 1) * voices[key].pitch * 2.6) * Math.cos(i * 0.4)) * 12 + 1;
              return <path key={i} d={`M${3 + i * 5} ${16 - h}v${h * 2}`}/>;
            })}
          </svg>
          <button type="button" disabled={!speech.local} className="sw-listen" onClick={() => listen(key)}
            aria-label={(listening === key ? 'Stop ' : 'Preview ') + voices[key].label + ' voice'}>
            <svg aria-hidden="true" viewBox="0 0 16 16" width="13" height="13" fill="currentColor">
              <path d={listening === key ? 'M3 3h10v10H3z' : 'M3 1l11 7-11 7z'}/>
            </svg>
            {listening === key ? 'Stop' : 'Listen'}
          </button>
        </div>
      ))}
    </div>
    <p className="sw-hint" role="status">
      {notice || (speech.ready && !speech.local
        ? 'Listening requires an English voice installed on this device. You can still select any narration style.'
        : 'These previews use a voice on this device. They demonstrate pacing and tone. The studio narrator may sound different.')}
    </p>
  </>;
}

export function WritingAid({ task, draft, apply }: { task: 'topic' | 'script'; draft: Draft; apply: (value: string) => void }) {
  const topic = task === 'topic';
  const limit = topic ? 5000 : scriptLimit(draft.kind);
  const field = topic ? 'brief' : 'script';
  const [ideas, setIdeas] = useState(false);
  const [suggestion, setSuggestion] = useState<{ source: 'outline' | 'device'; text: string } | null>(null);
  const [working, setWorking] = useState(false);
  const [notice, setNotice] = useState('');
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => {
    active.current?.abort();
    active.current = null;
  }, []);
  function reset() {
    active.current?.abort();
    active.current = null;
    setWorking(false);
    setNotice('');
    setIdeas(false);
    setSuggestion(null);
  }
  async function generate() {
    if (active.current) return;
    reset();
    setWorking(true);
    const controller = new AbortController();
    active.current = controller;
    try {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(45_000)]);
      const text = await writeLocally(browserModel(), task, draft, signal);
      if (!signal.aborted) setSuggestion({ source: 'device', text });
    } catch {
      if (!controller.signal.aborted) setNotice('On-device writing is unavailable right now. ' + (topic ? 'Try the topic prompts.' : 'Try the editable outline.'));
    } finally {
      if (active.current === controller) {
        active.current = null;
        setWorking(false);
      }
    }
  }
  function acceptDraft(value: string) {
    apply(value.trim());
    reset();
  }
  return (
    <div className="sw-aid">
      <div className="sw-inline">
        <button type="button" className="sw-light" onClick={() => {
          reset();
          if (topic) setIdeas(!ideas);
          else setSuggestion({ source: 'outline', text: outline(draft) });
        }}>
          <svg width="17" height="17" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
            <path d="M9 16c0-3-4-4-4-8a7 7 0 0 1 14 0c0 4-4 5-4 8zM9 20h6m-4 3h2"/>
          </svg>
          {topic ? (ideas ? 'Hide ideas' : 'Explore topics') : 'Build an outline'}
        </button>
        <button type="button" className="sw-link" onClick={working ? reset : generate}>
          {working ? 'Cancel draft' : 'Draft with on-device AI'}
        </button>
      </div>
      <p className="sw-hint" role="status">{working ? 'Writing on this device…' : notice || 'AI drafting needs a model already installed in this browser.'}</p>
      {ideas && <div className="sw-suggestion">
        <strong>{draft.brief.trim() ? 'Choose an angle to replace your brief' : 'Pick a starting point'}</strong>
        {topicIdeas(draft.brief).map(text => (
          <button type="button" className="sw-idea" key={text} onClick={() => acceptDraft(text)}>{text}<span aria-hidden="true">↗</span></button>
        ))}
      </div>}
      {suggestion && <div className="sw-suggestion">
        <label className="sw-field">
          {suggestion.source === 'outline' ? 'Editable outline' : 'On-device AI draft'}
          <textarea rows={6} value={suggestion.text} onChange={e => setSuggestion({ ...suggestion, text: e.target.value })}/>
        </label>
        <p className="sw-hint">{suggestion.text.length > limit ? 'Shorten this draft to ' + limit + ' characters.' :
          suggestion.source === 'outline' ? 'These prompts are a starting structure. Add the details you want to keep.' : 'Review the wording and verify facts before using this draft.'}</p>
        <div className="sw-inline">
          <button type="button" className="sw-action" disabled={!suggestion.text.trim() || suggestion.text.length > limit} onClick={() => acceptDraft(suggestion.text)}>
            {draft[field].trim() ? 'Replace ' + field : 'Use ' + field}
          </button>
          <button type="button" className="sw-link" onClick={reset}>Discard draft</button>
        </div>
      </div>}
    </div>
  );
}
