import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { armed } from '../ask-plan.ts';
import { SHEET_WORDS } from '../episode-plan.ts';

/**
 * One question before a tap that spends money (KI-911): the button as it was, and once tapped a small sheet with the
 * question, "Yes, go ahead" and "Not now" (a hold's paid choice asks the same way, sheet.tsx). The sheet has the frame
 * of the lifecycle confirm sheet, at the foot of a phone's screen, so it reads the same wherever the button stands (a
 * table's last cell, a row of buttons). "Yes" makes the call the button made before; anything else makes none.
 *
 * KI-911, three things that keep "Yes" from being said by accident:
 * - `off` is the button's own "not now" (it is disabled: busy, or its work has started elsewhere). A question still
 *   open when the button goes off is closed, so "Yes" cannot send what the button itself no longer would.
 * - The question opens under the finger that tapped the button, so a tap in its first moment (the second tap of a
 *   double tap) is not taken as "Yes", nor as a tap beside the sheet that would close it again.
 * - "Not now" is where the keyboard stands when the question opens, so a key pressed too soon answers no.
 */
export function AskFirst({ question, onYes, off = false, children }: { question: string; onYes: () => void; off?: boolean; children: (ask: () => void) => ReactNode }) {
  const [asking, setAsking] = useState(false);
  const questionId = useId();
  const openedAt = useRef<number | null>(null);
  const noButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (off) setAsking(false);
  }, [off]);
  useEffect(() => {
    if (!asking) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setAsking(false);
    };
    document.addEventListener('keydown', onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden'; // the page behind does not scroll under the sheet
    // The keyboard goes to "Not now", and back to the button it came from when the question closes.
    const cameFrom = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    noButton.current?.focus({ preventScroll: true });
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = overflow;
      if (cameFrom?.isConnected) cameFrom.focus({ preventScroll: true });
    };
  }, [asking]);
  const open = () => {
    if (off) return;
    openedAt.current = Date.now();
    setAsking(true);
  };
  const taken = () => armed(openedAt.current, Date.now());
  return (
    <>
      {children(open)}
      {asking && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-stone-900/50 sm:items-center sm:p-4"
          onClick={() => {
            if (taken()) setAsking(false);
          }}
          data-ask-first
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby={questionId}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md space-y-4 rounded-t-2xl bg-white p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] text-left shadow-xl sm:rounded-2xl"
          >
            <p id={questionId} className="text-base font-normal break-words whitespace-normal text-stone-900">
              {question}
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => {
                  if (!taken()) return;
                  setAsking(false);
                  onYes();
                }}
                className="min-h-12 flex-1 rounded-lg bg-stone-900 px-3 text-base font-semibold text-white hover:bg-stone-700"
                data-confirm-yes
              >
                {SHEET_WORDS.confirmYes}
              </button>
              <button
                ref={noButton}
                type="button"
                onClick={() => setAsking(false)}
                className="min-h-12 flex-1 rounded-lg bg-white px-3 text-base font-medium text-stone-900 ring-1 ring-stone-300 hover:bg-stone-50"
                data-confirm-no
              >
                {SHEET_WORDS.confirmNo}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
