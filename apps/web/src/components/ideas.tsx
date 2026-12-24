import type { IdeaView } from '@docengine/core';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { plainReason } from '../animation-plan.ts';
import { api } from '../api.ts';
import { ideaDecisions } from '../lifecycle-plan.ts';

const pill = 'inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap';

/**
 * KI-911: the words on the button of a channel's page that asks for ideas. Home names the button by these same words
 * where a batch of ideas could not be made, so "try again" says what to tap.
 */
export const PITCH_IDEAS_LABEL = 'Pitch 5 new ideas';

const RISK_LABELS: Record<string, string> = {
  SENSITIVE_TOPIC: 'Sensitive topic',
  THIN_SOURCES: 'Thin sources',
  REAL_PEOPLE: 'Real people portrayed',
  CONTESTED_HISTORY: 'Contested history',
  OVERDONE: 'Often done',
};
const STATUS_TONE: Record<IdeaView['status'], string> = {
  PITCHED: 'bg-amber-100 text-amber-800',
  APPROVED: 'bg-emerald-100 text-emerald-800',
  STARTED: 'bg-emerald-100 text-emerald-800',
  DENIED: 'bg-stone-200 text-stone-700',
  EXPIRED: 'bg-stone-100 text-stone-500',
  REJECTED: 'bg-red-100 text-red-800',
};
const BAND_TONE: Record<NonNullable<IdeaView['band']>, string> = { STRONG: 'bg-emerald-100 text-emerald-800', REVIEW: 'bg-amber-50 text-amber-900', REJECT: 'bg-red-100 text-red-800' };
const BAND_WORDS: Record<NonNullable<IdeaView['band']>, string> = { STRONG: 'strong candidate', REVIEW: 'worth a review', REJECT: 'rejected' };

/** An idea's scores in words ("Interest 7 · evidence 7 · …"), in the order its channel's criteria were scored. */
export function scoresText(scores: Readonly<Record<string, number>>): string {
  return Object.entries(scores)
    .map(([k, v], n) => `${n === 0 ? k.charAt(0).toUpperCase() + k.slice(1) : k} ${v}`)
    .join(' · ');
}

/** Invalidate everything an idea decision changes (the inbox, the idea lists, the projects). */
export function useIdeaRefresh() {
  const qc = useQueryClient();
  return () => {
    for (const key of ['inbox', 'ideas', 'projects', 'channels']) void qc.invalidateQueries({ queryKey: [key] });
  };
}

/**
 * One idea: what it is, why it would work, its scores and risks; approve or deny with a reason while it waits. In a
 * paused channel it is denied but not approved (a line says how to); in an archived one it is only read.
 */
export function IdeaCard({ idea: i, showChannel = false }: { idea: IdeaView; showChannel?: boolean }) {
  const refresh = useIdeaRefresh();
  const [reason, setReason] = useState('');
  const [denying, setDenying] = useState(false);
  const decide = useMutation({ mutationFn: (decision: 'APPROVE' | 'DENY') => api.decideIdea(i.id, { decision, ...(reason.trim() ? { reason: reason.trim() } : {}) }), onSuccess: refresh });
  const s = i.scores;
  const offers = ideaDecisions(i.channel);
  return (
    <article className="rounded-lg border border-stone-200 bg-white p-4" data-idea={i.id}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          {showChannel && <p className="text-xs text-stone-500">{i.channel.name}</p>}
          <h3 className="font-semibold break-words text-stone-900">{i.title}</h3>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className={`${pill} bg-stone-900 text-white`} title="Weighted by the channel's commissioning criteria">
            {i.score.toFixed(1)}/10
          </span>
          {i.band && i.status === 'PITCHED' && <span className={`${pill} ${BAND_TONE[i.band]}`} data-idea-band={i.band}>{BAND_WORDS[i.band]}</span>}
          <span className={`${pill} ${STATUS_TONE[i.status]}`}>{i.status === 'STARTED' ? 'in production' : i.status.toLowerCase()}</span>
        </div>
      </div>
      <p className="mt-2 text-sm break-words text-stone-800">
        <span className="font-medium">Hook:</span> {i.hook}
      </p>
      <p className="mt-1 text-sm break-words text-stone-700">{i.premise}</p>
      <p className="mt-1 text-sm break-words text-stone-700">
        <span className="font-medium">Angle:</span> {i.angle}
      </p>
      {i.whyNow && (
        <p className="mt-1 text-sm break-words text-stone-700">
          <span className="font-medium">Why now:</span> {i.whyNow}
        </p>
      )}
      <dl className="mt-2 grid gap-1 text-xs text-stone-600 sm:grid-cols-2">
        {i.thumbnail && (
          <div className="min-w-0">
            <dt className="inline font-medium">Thumbnail: </dt>
            <dd className="inline break-words">{i.thumbnail}</dd>
          </div>
        )}
        <div className="min-w-0">
          <dt className="inline font-medium">Evidence: </dt>
          <dd className="inline break-words">{i.evidenceNotes}</dd>
        </div>
      </dl>
      <p className="mt-2 text-xs text-stone-500">
        {scoresText(s)} · {i.targetMinutesMin}–{i.targetMinutesMax} min
      </p>
      {i.hardFailures.length > 0 && (
        <ul className="mt-2 space-y-0.5 text-xs text-red-800" data-idea-hard-failures>
          {i.hardFailures.map((h) => (
            <li key={h} className="break-words">
              Hard failure: {h}
            </li>
          ))}
        </ul>
      )}
      {i.risks.length > 0 && (
        <ul className="mt-2 flex flex-wrap gap-1.5">
          {i.risks.map((r) => (
            <li key={r.kind + r.detail} className={`${pill} bg-red-50 text-red-800`} title={r.detail}>
              {RISK_LABELS[r.kind] ?? r.kind}
            </li>
          ))}
        </ul>
      )}
      {i.status === 'PITCHED' ? (
        <div className="mt-3 space-y-2">
          {offers.line && (
            <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm break-words text-amber-950" data-idea-held={i.channel.status}>
              <Link to={`/channels/${i.channel.slug}`} className="font-medium underline">
                {offers.line}
              </Link>
              . You can still deny it.
            </p>
          )}
          {offers.deny && denying && (
            <textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={2}
              maxLength={1000}
              placeholder="Why not? The Ideas agent learns from it (e.g. too small a story, done to death, not our tone)."
              className="w-full rounded-md border border-stone-300 p-2 text-sm"
              aria-label={`Why deny ${i.title}`}
            />
          )}
          {(offers.approve || offers.deny) && (
            <div className="flex flex-wrap gap-2">
              {offers.approve && (
                <button type="button" disabled={decide.isPending} onClick={() => decide.mutate('APPROVE')} className="min-h-10 rounded-md bg-emerald-700 px-4 text-sm font-medium text-white disabled:opacity-40" data-idea-approve>
                  Approve and start
                </button>
              )}
              {offers.deny &&
                (denying ? (
                  <button type="button" disabled={decide.isPending} onClick={() => decide.mutate('DENY')} className="min-h-10 rounded-md bg-stone-800 px-4 text-sm font-medium text-white disabled:opacity-40" data-idea-deny>
                    Deny{reason.trim() ? ' with this reason' : ''}
                  </button>
                ) : (
                  <button type="button" onClick={() => setDenying(true)} className="min-h-10 rounded-md border border-stone-300 px-4 text-sm font-medium text-stone-800" data-idea-deny>
                    Deny…
                  </button>
                ))}
            </div>
          )}
          {decide.error && <p className="text-xs break-words text-red-700">{plainReason(decide.error.message)}</p>}
        </div>
      ) : (
        <p className="mt-2 text-xs break-words text-stone-500">
          {i.decidedBy ? `Decided by ${i.decidedBy}` : ''}
          {i.reason ? ` — “${i.reason}”` : ''}
          {i.projectId && (
            <>
              {' · '}
              <Link to={`/projects/${i.projectId}`} className="text-stone-700 underline">
                open the project
              </Link>
            </>
          )}
        </p>
      )}
    </article>
  );
}
