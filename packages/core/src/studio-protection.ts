export type SupportKind = 'REFUND' | 'DISPUTE' | 'RIGHTS';
export type ProtectionAction = 'BLOCK' | 'UNBLOCK' | 'NOTE';

export type SupportCase = {
  id: string;
  category: SupportKind;
  message: string;
  createdAt: string;
  resolvedAt: string | null;
  resolution: string | null;
};

export type AccountIncident = Omit<SupportCase, 'category'> & {
  orderId: string | null;
  category: SupportKind | ProtectionAction;
  actorId: string;
  resolvedBy: string | null;
};

export type AccountJournal = {
  memberId: string;
  version: number;
  blocked: boolean;
  closing: boolean;
  channels: { id: string; name: string; paused: boolean; scheduled: number; held: number; destination: string | null }[];
  entries: AccountIncident[];
  hasMore: boolean;
};

export type SupportHistory = {
  orderId: string;
  cases: SupportCase[];
};

// Cues for manual investigation. No score changes account privileges.
export type ProtectionSignal = 'BRIEFS' | 'CANCELLATIONS' | 'CHARGEBACKS' | 'REFUNDS' | 'PENDING' | 'DISPUTES' | 'RIGHTS';

export type ProtectionAccount = {
  memberId: string;
  email: string;
  blocked: boolean;
  openCases: number;
  signals: Partial<Record<ProtectionSignal, number>>;
};

export type ProtectionSummary = {
  clients: ProtectionAccount[];
  attention: number;
  openCases: number;
  blocked: number;
};
