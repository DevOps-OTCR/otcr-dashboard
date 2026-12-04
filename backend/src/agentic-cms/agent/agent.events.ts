import type { ResearchChatResult } from '../research/research-chat.tool';
// Events streamed from POST /agentic-cms/chat as Server-Sent Events
export type AgentSource = { id: number; title: string; url: string };

// config = a server setting (key, model, consent) needs an admin; retrying will not help.
export type AgentErrorKind = 'model' | 'rate_limit' | 'auth' | 'config' | 'disabled' | 'internal';

export type AgentEvent =
  | { type: 'conversation'; id: string }
  | { type: 'text_delta'; text: string }
  // Replaces all of this reply's text so far, e.g. after the word-limit cut.
  | { type: 'text_replace'; text: string }
  | { type: 'tool_start'; id: string; name: string; label: string }
  /** awaitingApproval: the write was only prepared; nothing happens until the user approves. */
  | { type: 'tool_end'; id: string; ok: boolean; note?: string; awaitingApproval?: true }
  // A write tool was called. Nothing has been written; the user approves with the id in the next request.
  | {
      type: 'approval_required'; id: string; tool: string;
      target: { deliverable: string; file: string; version: number; submittedAt: string; snapshot: string; section?: string };
      summary: string; items: { where: string; text: string }[];
    }
  | { type: 'sources'; sources: AgentSource[] }
  | { type: 'error'; kind: AgentErrorKind; retryable: boolean; message: string }
  | { type: 'research_edit'; projectId: string; deliverableId: string; result: ResearchChatResult }
  | { type: 'done' };

export type SendEvent = (event: AgentEvent) => void;