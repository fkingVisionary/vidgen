import { useState, type FormEvent } from 'react';
import {
  audienceAges, audienceCsvHeader, audienceFeatures, audienceTemplate, importAudienceCsv, maxAnthologyBytes,
  parseAnthologyJson, registerAudienceVideo, type AudienceBook, type AudienceFeature, type AudienceVideo,
} from '@docengine/core';
import { primary, secondary } from './components/ui.ts';
import { orderCard, orderField } from './studio-orders.ts';

const hint = 'text-xs leading-relaxed text-stone-600';
const summary = 'cursor-pointer py-2 font-semibold text-teal-800';
const grid = 'grid min-w-0 gap-3 sm:grid-cols-2';
const labels = { opening: 'Opening', titleStyle: 'Title style', thumbnail: 'Thumbnail style', pace: 'Pace' };

function field(data: FormData, key: string) { return String(data.get(key) ?? '').trim(); }
function value(data: FormData, key: string) {
  const raw = field(data, key);
  if (raw && !/^-?\d+(?:\.\d+)?$/.test(raw)) throw new Error('Use numbers with a decimal point and no thousands separators.');
  return raw;
}

export function registerFromForm(book: AudienceBook, data: FormData, inspection?: string) {
  const cut = inspection ? parseAnthologyJson(inspection) : undefined;
  const format = field(data, 'format') === 'short' ? 'short' : 'episode';
  const date = new Date(field(data, 'publishedAt'));
  if (!Number.isFinite(date.valueOf())) throw new Error('Supply the original publication date and time.');
  const features: Partial<Record<AudienceFeature, string>> = {};
  for (const key of audienceFeatures) if (field(data, key)) features[key] = field(data, key);
  const cost = value(data, 'cost');
  if (cost && !/^\d+(?:\.\d{1,2})?$/.test(cost)) throw new Error('Enter a nonnegative USD cost to the nearest cent.');
  const runtime = value(data, 'runtime');
  if (runtime && !/^\d+(?:\.\d{1,3})?$/.test(runtime)) throw new Error('Enter a positive duration in seconds to three decimal places or fewer.');
  return registerAudienceVideo(book, {
    id: field(data, 'upload'), title: field(data, 'title'), features, format, publishedAt: date.toISOString(),
    parentId: format === 'short' ? field(data, 'parentId') || null : null,
    durationMs: runtime ? Math.round(Number(runtime) * 1000) : cut?.media.durationMs ?? 0,
    costCents: cost ? Math.round(Number(cost) * 100) : null,
    masterSha256: field(data, 'master').toLowerCase() || cut?.media.sha256 || '',
  }, cut);
}

/** Route hand-entered measurements through the exact same rules as bulk CSV import. */
export function addObservation(book: AudienceBook, video: AudienceVideo, data: FormData) {
  const prefix = [book.source, book.channelId, video.id, video.masterSha256, field(data, 'window')];
  const keys = ['views','engagedViews','watchSeconds','impressions','ctrPercent','subscribers','linkShown','linkClicks'];
  const lines = [audienceCsvHeader, [...prefix, ...keys.map(k => value(data, k)), '', ''].join(',')];
  for (const line of field(data, 'curve').split(/\r?\n/).map(s => s.trim()).filter(Boolean)) {
    const match = /^(\d+(?:\.\d{1,3})?)[,\s]+(\d+(?:\.\d{1,2})?)%?$/.exec(line);
    if (!match) throw new Error('Enter each point as seconds, then a comma, then the retention percentage.');
    lines.push([...prefix, ...keys.map(() => ''), match[1], match[2]].join(','));
  }
  return importAudienceCsv(book, lines.join('\n'));
}

type Props = { book: AudienceBook; onChange: (next: AudienceBook) => void };
function Inventory({ book, onChange }: Props) {
  const [short, setShort] = useState(false);
  const [inspection, setInspection] = useState('');
  const [error, fail] = useState('');
  const [added, notify] = useState('');
  const [loading, working] = useState(false);
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    try {
      const form = e.currentTarget;
      const next = registerFromForm(book, new FormData(form), short ? undefined : inspection);
      onChange(next);
      form.reset();
      setShort(false);
      setInspection('');
      fail('');
      notify('Registered ' + next.videos.at(-1)!.title + '. Add measurements below or import a CSV.');
    } catch (err) { fail((err as Error).message); notify(''); }
  }
  return <details>
    <summary className={summary}>Register a published upload</summary>
    <p className={hint}>Use a unique short ID, the original release time and the final master. Dates use this device’s timezone. The workbook must cover the release date.</p>
    <form onSubmit={submit} className="space-y-3 pt-3">
      <div className={grid}>
        <label>Format<select name="format" value={short ? 'short' : 'episode'} className={orderField}
          onChange={e => { setShort(e.currentTarget.value === 'short'); setInspection(''); }}>
          <option value="episode">Episode</option><option value="short">Short</option>
        </select></label>
        <label>Upload ID<input name="upload" maxLength={64} required autoComplete="off" className={orderField} /></label>
        <label>Upload title<input name="title" maxLength={160} required className={orderField} /></label>
        <label>Published locally<input type="datetime-local" name="publishedAt" required className={orderField} /></label>
        {short && <label>Linked episode<select name="parentId" className={orderField}>
          <option value="">No link</option>
          {book.videos.filter(v => v.format === 'episode').map(v => <option key={v.id} value={v.id}>{v.title}</option>)}
        </select></label>}
      </div>
      {!short && <div className="space-y-2">
        <label className={secondary + ' inline-flex cursor-pointer items-center focus-within:outline'}>
          {inspection ? 'Replace inspection JSON' : 'Optional inspection JSON'}
          <input type="file" className="sr-only" accept=".json,application/json" disabled={loading} onChange={async e => {
            const f = e.currentTarget.files?.[0];
            e.currentTarget.value = '';
            if (!f) return;
            working(true);
            setInspection('');
            try {
              if (!f.size || f.size > maxAnthologyBytes) throw new Error('Use an anthology inspection up to 1 MiB.');
              const input = new TextDecoder('utf-8', { fatal: true }).decode(await f.arrayBuffer());
              if (parseAnthologyJson(input).source !== book.source) throw new Error('Keep synthetic cuts separate from measured uploads.');
              setInspection(input);
              fail('');
            } catch (err) { fail((err as Error).message); } finally { working(false); }
          }} />
        </label>
        <p className={hint}>{inspection ? 'Timing loaded. Leave the digest and runtime empty to use the inspected values.'
          : 'Load the inspected cut for per-story retention. Otherwise enter the runtime and SHA-256 digest below.'}</p>
        {inspection && <button type="button" className={secondary} onClick={() => setInspection('')}>Remove inspection</button>}
      </div>}
      <label className="block">Master SHA-256<input name="master" required={!inspection || short} maxLength={64}
        autoComplete="off" spellCheck={false} pattern="[a-fA-F0-9]{64}" className={orderField} /></label>
      <div className={grid}>
        <label>Runtime in seconds<input name="runtime" inputMode="decimal" required={!inspection || short} className={orderField} /></label>
        <label>Production cost in USD<input name="cost" inputMode="decimal" className={orderField} /></label>
      </div>
      <p className={hint}>Optional creative labels help compare uploads. Reuse the same wording for the same choice.</p>
      <div className={grid}>{audienceFeatures.map(k => <label key={k}>{labels[k]}
        <input name={k} maxLength={56} className={orderField} /></label>)}</div>
      <button className={primary} type="submit" disabled={loading}>Register upload</button>
      {error && <p role="alert" className="text-rose-800">{error}</p>}
      {added && <p role="status" className={hint}>{added}</p>}
    </form>
  </details>;
}

function Snapshot({ book, onChange }: Props) {
  const [selected, pick] = useState('');
  const [age, choose] = useState('168');
  const [error, fail] = useState('');
  const [added, notify] = useState('');
  const video = book.videos.find(v => v.id === selected) ?? book.videos.at(-1);
  if (!video) return null;
  const upload = video;
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    try {
      const next = addObservation(book, upload, new FormData(e.currentTarget));
      onChange(next);
      e.currentTarget.reset();
      fail('');
      notify('Recorded the ' + age + '-hour snapshot for ' + upload.title + '.');
    } catch (err) { fail((err as Error).message); notify(''); }
  }
  return <details>
    <summary className={summary}>Enter a snapshot</summary>
    <p className={hint}>Use cumulative totals from publication to the selected age. Leave missing values blank. Existing readings cannot be overwritten.</p>
    <form className="space-y-3 pt-3" onSubmit={submit}>
      <label className="block">Published upload<select className={orderField} value={video.id}
        onChange={e => { pick(e.currentTarget.value); fail(''); notify(''); }}>
        {book.videos.map(v => <option key={v.id} value={v.id}>{v.title} · {v.id}</option>)}
      </select></label>
      <label className="block">Age at measurement<select className={orderField} value={age} name="window"
        onChange={e => { choose(e.currentTarget.value); fail(''); notify(''); }}>
        {audienceAges.map(n => <option key={n} value={n}>{n > 24 ? n / 24 + ' days' : n === 1 ? '1 hour' : n + ' hours'}</option>)}
      </select></label>
      <div key={video.id + '/' + age} className="space-y-3">
        <div className={grid}>
          <label>Total views<input required className={orderField} inputMode="numeric" name="views" /></label>
          {video.format === 'short' && <label>Engaged views<input className={orderField} inputMode="numeric" name="engagedViews" /></label>}
          <label>Watch seconds<input className={orderField} inputMode="numeric" name="watchSeconds" /></label>
          <label>Impressions<input className={orderField} inputMode="numeric" name="impressions" /></label>
          <label>Impression CTR (%)<input className={orderField} inputMode="decimal" name="ctrPercent" /></label>
          <label>Net subscribers<input className={orderField} name="subscribers" /></label>
          {video.parentId && <>
            <label>Link exposures<input className={orderField} inputMode="numeric" name="linkShown" /></label>
            <label>Link clicks<input className={orderField} inputMode="numeric" name="linkClicks" /></label>
          </>}
        </div>
        <label className="block">Retention points in seconds, percent
          <textarea name="curve" rows={4} maxLength={100000} className={orderField} placeholder={'0,100\n15,92\n30,86.5'} />
        </label>
      </div>
      <button className={primary} type="submit">Save snapshot</button>
      {error && <p role="alert" className="text-rose-800">{error}</p>}
      {added && <p role="status" className={hint}>{added}</p>}
    </form>
  </details>;
}

export function AudienceRegistration({ book, onChange }: Props) {
  const [error, fail] = useState('');
  return <section className={orderCard}>
    <details>
      <summary className={summary}>Start a channel workbook</summary>
      <form className="space-y-3 pt-2" onSubmit={e => {
        e.preventDefault();
        try {
          const next = audienceTemplate(field(new FormData(e.currentTarget), 'channel'));
          if (book.source === 'measured' && next.channelId === book.channelId) throw new Error('Choose a new channel ID.');
          onChange(next);
        } catch (err) { fail((err as Error).message); }
      }}>
        <label className="block">Channel ID<input className={orderField} name="channel" maxLength={64} required /></label>
        <p className={hint}>Use letters, numbers, dots, underscores and hyphens. No channel connection or authorisation is needed.</p>
        <label className="flex items-start gap-2"><input className="mt-1" required type="checkbox" />
          Replace this tab’s workbook with an empty one. Download your current work first.</label>
        <button type="submit" className={primary}>Start workbook</button>
        {error && <p role="alert" className="text-rose-800">{error}</p>}
      </form>
    </details>
    <Inventory book={book} onChange={onChange} />
    <Snapshot book={book} onChange={onChange} />
  </section>;
}
