import type { DossierView, IdeaRisk, ResearchView } from '@docengine/core';
import type { ReactNode } from 'react';
import { leftToYou, riskLines } from '../research-plan.ts';
import { AskFirst } from './ask-first.tsx';

/**
 * What both pages that decide on research (its own page and the project page) show at that gate (KI-971): what the pitch
 * warned of, what the research itself leaves to them (KI-995), and a Reject that asks once first.
 */

/** KI-995: what this version of the research leaves to the person who decides, first above the approve buttons. */
export function LeftToYou({ dossier }: { dossier: DossierView | null }) {
  const left = dossier ? leftToYou(dossier) : [];
  if (left.length === 0) return null;
  return (
    <div className="mt-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950" data-left-to-you>
      <p className="font-medium">The research could not settle these. Look at them before you decide</p>
      <ul className="mt-1 list-disc space-y-1 pl-5">
        {left.map((x) => (
          <li key={x.text} className="break-words">
            {x.text}
            {x.about.map((fact) => (
              <span key={fact} className="block text-xs">
                {fact}
              </span>
            ))}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The pitch's warnings about the story, for above the approve buttons; nothing where there are none. */
export function StoryWarnings({ risks }: { risks: readonly IdeaRisk[] | undefined }) {
  const warnings = riskLines(risks);
  if (warnings.length === 0) return null;
  return (
    <div className="mt-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950" data-story-risks>
      <p className="font-medium">Look at these with care</p>
      <ul className="mt-1 list-disc space-y-1 pl-5">
        {warnings.map((w) => (
          <li key={w.label + w.detail} className="break-words">
            <span className="font-medium">{w.label}:</span> {w.detail}
          </li>
        ))}
      </ul>
      <p className="mt-1 text-xs">
        Noted when the story was pitched, before this research. A reminder, not a legal check.
      </p>
    </div>
  );
}

/**
 * Both where the page reads them apart from what it decides on (the project page). While that read is out, and
 * where it failed, a line says so: nothing at all would read as "the pitch warned of nothing".
 */
export function StoryWarningsRead({ read }: { read: { data: ResearchView | undefined; isError: boolean } }) {
  if (read.data) {
    return (
      <>
        <LeftToYou dossier={read.data.dossier} />
        <StoryWarnings risks={read.data.storyRisks} />
      </>
    );
  }
  return read.isError ? (
    <p className="mt-3 text-sm font-medium text-red-800" data-story-risks-failed>
      The warnings about this story could not be loaded, if there are any. Open the research before you decide.
    </p>
  ) : (
    <p className="mt-3 text-sm text-stone-600" data-story-risks-loading>
      Looking for warnings about this story…
    </p>
  );
}

/**
 * The button that rejects this version of the research, which buys it again: asked once first. The question is about
 * this version alone, so it closes when the page learns of another one under it (decided on another device while the
 * phone was locked). A page that has not learned of it yet sends the version it shows (decidedVersion), and the server
 * refuses: "Yes" never rejects what was not there when the question was asked.
 */
export function RejectResearch({ version, question, onYes, off, className, children }: {
  version: number | undefined;
  question: string;
  onYes: () => void;
  off: boolean;
  className: string;
  children: ReactNode;
}) {
  return (
    <AskFirst key={version} question={question} onYes={onYes} off={off}>
      {(ask) => (
        <button disabled={off} onClick={ask} className={className} data-reject-research>
          {children}
        </button>
      )}
    </AskFirst>
  );
}
