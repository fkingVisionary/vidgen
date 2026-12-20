/** Owner-only snapshot. The public catalogue exposes only availability and offer terms. */
export interface StudioRegistration {
  version: number;
  paused: boolean;
  limit: number | null;
  clients: number;
  invited: number;
  remaining: number | null;
  checkedAt: string;
  /** Why immediate sign-up is unavailable, independent of an invite-only storefront. */
  hold: 'paused' | 'full' | 'setup' | 'intake' | 'storage' | 'workers' | 'slots' | 'pricing' | 'budget' | null;
}
