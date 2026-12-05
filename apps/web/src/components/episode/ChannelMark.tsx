import { Link } from 'react-router';

/**
 * The channel's mark: its initial on a small square (a channel's brand mascot is not read here; KNOWN_ISSUES KI-275).
 * Used beside the New video sheet's header and on an episode's card while it has no picture yet.
 */
export function ChannelMark({ name, size = 'sm' }: { name: string; size?: 'sm' | 'lg' }) {
  const initial = (name.trim()[0] ?? '?').toUpperCase();
  const box = size === 'lg' ? 'size-12 text-xl rounded-lg' : 'size-6 text-xs rounded-md';
  return (
    <span className={`inline-flex shrink-0 items-center justify-center bg-amber-300 font-bold text-stone-900 ${box}`} aria-hidden="true" data-channel-mark>
      {initial}
    </span>
  );
}

/** The black "New video" button (Home, Making, a channel's page): opens the New video sheet, for a channel when given. */
export function NewVideoButton({ channel, className = '' }: { channel?: string; className?: string }) {
  return (
    <Link
      to={channel ? `/new?channel=${encodeURIComponent(channel)}` : '/new'}
      className={`inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full bg-stone-900 px-4 text-sm font-semibold text-white hover:bg-stone-700 ${className}`}
      data-new-video
    >
      <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" aria-hidden="true">
        <path d="M12 5v14M5 12h14" />
      </svg>
      New video
    </Link>
  );
}
