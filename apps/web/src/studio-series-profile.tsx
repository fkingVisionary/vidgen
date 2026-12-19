import { seriesDueDate, type BillingOrder, type SeriesProfile, type SeriesView, type StudioKit, type StudioMemoryView, type StudioSeries } from '@docengine/core';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { request } from './api.ts';
import { useStudioSession } from './studio-account.tsx';
import { formatCents } from './studio-billing.ts';
import { titleOf } from './studio-creator.ts';
import { DirectionFields, hint, primary, secondary } from './studio-memory-fields.tsx';
import { blankDirection } from './studio-memory-model.ts';
import { orderField as field, ordersUrl } from './studio-orders.ts';
import { channelInput, frequencies, seriesProfile, settingsError } from './studio-series-model.ts';
import { looks, voices } from './studio-wizard-data.ts';

const label = 'block min-w-0 text-sm font-semibold';
const grid = 'grid min-w-0 gap-4 sm:grid-cols-2';

export function SeriesSettings({ view, channel, projects, save, cancel }: {
  view: SeriesView; channel?: StudioSeries; projects: BillingOrder[];
  save: (profile: SeriesProfile) => void; cancel?: () => void;
}) {
  const { workspace, user } = useStudioSession();
  const [profile, setProfile] = useState<SeriesProfile>(() => channel ?? seriesProfile(view.today));
  const [budget, setBudget] = useState(channel ? (channel.monthlyCents / 100).toFixed(2) : '');
  const [attempted, setAttempted] = useState(false);
  const [directionOpen, setDirectionOpen] = useState(false);
  const saved = useQuery({
    queryKey: ['order-kit', workspace.id, user?.id],
    queryFn: () => request<{ kit: StudioKit | null }>('GET', ordersUrl + '/kit'), retry: false,
  });
  const memory = useQuery({
    queryKey: ['studio-memory', workspace.id, user?.id],
    queryFn: () => request<StudioMemoryView>('GET', ordersUrl + '/memory'), retry: false,
  });
  const update = (patch: Partial<SeriesProfile>) => setProfile(old => ({ ...old, ...patch }));
  const kit = profile.kit;
  const brand = (patch: Partial<StudioKit>) => update({ kit: { ...kit, ...patch } });
  const input = channelInput(profile, budget);
  const issue = settingsError(input, view.today);
  const past = projects.filter(p => !!p.creative);
  return (
    <form className="min-w-0 space-y-5" onSubmit={event => {
      event.preventDefault();
      setAttempted(true);
      if (!issue) save(input);
    }}>
      <div>
        <h3 className="text-lg font-semibold">{channel ? 'Edit channel' : 'Plan a channel'}</h3>
        <p className={hint}>Each channel has its own calendar, style and limit. Saving settings never orders a video.</p>
      </div>
      <div className={grid}>
        <label className={label}>Channel name
          <input className={field} value={profile.name} maxLength={80} placeholder="The Greenhouse" required
            onChange={e => update({ name: e.target.value })} />
        </label>
        <label className={label}>Series title (optional)
          <input className={field} value={profile.series} maxLength={100} placeholder="A year in the garden"
            onChange={e => update({ series: e.target.value })} />
        </label>
      </div>
      <label className={label}>Channel subjects
        <input className={field} value={profile.niche} maxLength={180} placeholder="Australian gardens, native bees, urban farming" required
          onChange={e => update({ niche: e.target.value })} />
        <span className={hint}>Separate subjects with commas to vary your topic ideas.</span>
      </label>
      <label className={label}>Story continuity (optional)
        <textarea className={field} rows={2} value={profile.continuity} maxLength={1000}
          placeholder="Visit the same balcony each month and revisit last episode’s seedlings."
          onChange={e => update({ continuity: e.target.value })} />
      </label>
      <div className={grid}>
        <label className={label}>Quote frequency
          <select className={field} value={profile.cadence} onChange={e => update({ cadence: e.target.value as SeriesProfile['cadence'] })}>
            {Object.entries(frequencies).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
          </select>
        </label>
        <label className={label}>First quote date
          <input type="date" required className={field} value={profile.firstDate} min="2000-01-01"
            max={seriesDueDate(view.today, 365)} onChange={e => update({ firstDate: e.target.value })} />
          <span className={hint}>Calendar in {view.timeZone}</span>
        </label>
        <label className={label}>Monthly limit (USD)
          <input className={field} required inputMode="decimal" maxLength={12} value={budget} placeholder="0.00"
            onChange={e => setBudget(e.target.value)} />
          <span className={hint}>{view.priceCents ? formatCents(view.priceCents) + ' per episode before credits.' : 'Episode pricing currently unavailable.'}</span>
        </label>
        <label className={label}>Shorts per episode
          <select className={field} value={profile.shortsPerEpisode} onChange={e => update({ shortsPerEpisode: +e.target.value })}>
            {Array.from({ length: 13 }, (_, n) => <option key={n} value={n}>{n}</option>)}
          </select>
          <span className={hint}>Planning only. Shorts are excluded from quotes.</span>
        </label>
      </div>
      <section className="min-w-0 space-y-4 rounded-xl bg-[#f4f8f6] p-3 sm:p-4">
        <h4 className="font-semibold">Channel style</h4>
        {(saved.data?.kit || past.length > 0) && <label className={label}>Copy look and voice
          <select className={field} value="" onChange={e => {
            const chosen = e.target.value === 'saved' ? saved.data?.kit : past.find(p => p.id === e.target.value)?.creative?.kit;
            if (chosen) update({ kit: chosen });
          }}>
            <option value="">Choose a kit or project</option>
            {saved.data?.kit && <option value="saved">Saved kit · {saved.data.kit.name || 'Untitled'}</option>}
            {past.map(p => <option key={p.id} value={p.id}>{titleOf(p).slice(0, 80)}</option>)}
          </select>
        </label>}
        <div className={grid}>
          <label className={label}>Look
            <select className={field} value={kit.look} onChange={e => brand({ look: e.target.value as StudioKit['look'] })}>
              {Object.entries(looks).map(([value, { label }]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <label className={label}>Narration style
            <select className={field} value={kit.voice} onChange={e => brand({ voice: e.target.value as StudioKit['voice'] })}>
              {Object.entries(voices).map(([value, { label }]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <label className={label}>Audience
            <input className={field} value={kit.audience} maxLength={200} placeholder="Home gardeners" onChange={e => brand({ audience: e.target.value })} />
          </label>
          <label className={label}>Channel tone
            <input className={field} value={kit.tone} maxLength={120} placeholder="Curious, unhurried" onChange={e => brand({ tone: e.target.value })} />
          </label>
        </div>
        <label className="flex min-h-11 items-center gap-3 text-sm font-semibold">Accent
          <input type="color" className="h-11 w-14 cursor-pointer" value={kit.color} onChange={e => brand({ color: e.target.value })} />
          <span className={hint}>{kit.color}</span>
        </label>
        <button type="button" aria-expanded={directionOpen} className="min-h-11 text-left text-sm font-semibold text-[#076052] hover:underline"
          onClick={() => setDirectionOpen(!directionOpen)}>
          {directionOpen ? 'Hide' : profile.direction ? 'Edit' : 'Add'} cast, pacing and direction
        </button>
        {directionOpen && <>
          {memory.data?.profile && <button type="button" className={secondary}
            onClick={() => update({ direction: memory.data?.profile ?? undefined })}>Copy my creative profile</button>}
          <DirectionFields value={profile.direction ?? blankDirection} change={direction => update({ direction })} />
        </>}
      </section>
      {channel && <p className={hint}>Changes to the channel style and cadence apply to future plans. Existing briefs keep their original creative settings.</p>}
      {attempted && issue && <p role="alert" className="text-sm text-red-800">{issue}</p>}
      <div className="flex flex-wrap gap-3">
        <button className={primary} type="submit">Save channel</button>
        {cancel && <button className={secondary} type="button" onClick={cancel}>Cancel</button>}
      </div>
    </form>
  );
}
