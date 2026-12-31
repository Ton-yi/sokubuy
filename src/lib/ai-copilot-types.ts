import type { DemandPriority } from './cloud-demand.ts';
import type { EventPriorityMode } from '../domain/priority.ts';
import type { CopilotNavAction } from './copilot-nav.ts';

export type CopilotDesktopEntryMode = 'floating' | 'sidebar';
export type CopilotAttachment = {
  bucket?: string; path: string; mimeType: 'image/jpeg' | 'image/png' | 'image/webp'; name?: string;
};
export type CopilotCropBox = { x: number; y: number; width: number; height: number };

export type CopilotProposalItem = {
  itemName: string; quantity: number; unitPriceMinor: number | null;
  maxUnitPriceMinor?: number | null; imageIndex?: number | null; cropBox?: CopilotCropBox | null;
};

export type CopilotBoothMatch = {
  matched: boolean; boothId: string | null; joinedBoothId: string | null;
  hallId: string | null; hallName: string | null; eventDay: string | null;
  boothCode: string | null; existingBoothName: string | null;
};

export type CopilotBoothCandidateReason =
  | 'exact'
  | 'tolerant'
  | 'hall_stripped'
  | 'homoglyph'
  | 'circle_lookup'
  | 'nearby';

export type CopilotBoothCandidate = {
  boothId: string;
  joinedBoothId: string | null;
  hallId: string | null;
  hallName: string | null;
  eventDay: string | null;
  boothCode: string;
  existingBoothName: string | null;
  reason?: CopilotBoothCandidateReason;
};

export type CopilotProposalAccessStatus = 'manageable' | 'runner_only' | 'unjoined_joinable' | 'unjoined_passphrase';
export type CopilotProposal = {
  kind: 'task_batch_proposal'; teamId: string | null; eventId: string | null;
  imageIndices?: number[]; previewEventId?: string | null; canJoinToWrite?: boolean;
  priorityMode?: EventPriorityMode;
  targetEventAccess?: 'writable' | 'readonly_member' | 'unjoined_team_event' | 'unknown';
  eventAccessStatus?: CopilotProposalAccessStatus; canJoinDirectly?: boolean;
  eventName: string | null; canManageEvent?: boolean; eventDay: string | null;
  hallName: string | null; boothCode: string | null; boothName: string | null;
  circleName?: string | null;
  boothInfoUrl: string | null; customerName: string | null; priority: DemandPriority;
  orderNote: string | null; items: CopilotProposalItem[]; boothMatch?: CopilotBoothMatch | null;
  boothCandidates?: CopilotBoothCandidate[];
  extraProposals?: CopilotProposal[];
};

export type CopilotProposalStatus = 'pending' | 'executed' | 'dismissed';

export type CopilotExecutedResult = {
  taskIds: string[]; eventId: string; boothCode: string;
  itemCount: number; customerName: string; executedAt: string;
  items?: Array<{ itemName: string; quantity: number; unitPriceMinor: number | null }>;
};

export type CopilotThread = {
  id: string; title: string; activeTeamId: string | null; activeEventId: string | null;
  createdAt: string; updatedAt: string; messageCount: number;
};

export type CopilotMessage = {
  id: string;
  threadId: string;
  role: 'user' | 'assistant';
  content: string;
  attachments: CopilotAttachment[];
  sourceMessageId?: string;
  replyIndex?: number;
  sourceAttachments?: CopilotAttachment[];
  navActions: CopilotNavAction[];
  proposal: CopilotProposal | null;
  proposals?: CopilotProposal[];
  proposalStatus: CopilotProposalStatus | null;
  executedResult: CopilotExecutedResult | null;
  createdAt: string;
  updatedAt: string;
};

export type CopilotInvokeResult = {
  reply: string;
  navActions: CopilotNavAction[];
  proposal: CopilotProposal | null;
  proposals: CopilotProposal[];
  quota?: unknown;
};

export type CopilotProposalClaimResult =
  | { claimed: true; claimToken: string; operationId: string }
  | { claimed: false; reason: 'in_progress' | 'already_resolved'; proposalStatus: CopilotProposalStatus; executedResult: CopilotExecutedResult | null };
