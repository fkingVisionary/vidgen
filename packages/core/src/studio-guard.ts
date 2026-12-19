export type GuardAlert = {
  key: string;
  reason: 'DELIVERY' | 'REVISIONS' | 'PRICING' | 'PROVIDER' | 'COST' | 'STOP' | 'CAPACITY' | 'PERSONAL';
  urgent: boolean;
  title: string;
  detail: string;
  orderId?: string;
  memberId?: string;
  draft?: string;
  reviewed: boolean;
  canReview: boolean;
};

export type GuardView = {
  asOf: string;
  alerts: GuardAlert[];
  total: number;
  reserved: number;
  protectedSlots: number;
  full: boolean;
  paused: boolean;
  stopId: string | null;
  automation: boolean;
  episodes: { id: string; title: string; dueAt: string; minutes: number }[];
};

export type GuardAction =
  | { action: 'schedule'; title: string; dueAt: string; minutes: number }
  | { action: 'finish' | 'remove'; id: string }
  | { action: 'review'; key: string }
  | { action: 'outage'; provider: 'voice' | 'storage' | 'image' | 'language' | 'other' };
