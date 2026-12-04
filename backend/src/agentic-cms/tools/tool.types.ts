import type { z } from 'zod';
import type { AgentSource } from '../agent/agent.events';
import type { AgentUser } from '../agent/agent.types';

/**
 * Everything a tool may rely on. projectId/sprintId come from the request after
 * the controller checked project access — tools must use these, never a project
 * id chosen by the model, so a tool cannot reach another project's records.
 */
export interface ToolContext {
  user: AgentUser;
  projectId: string;
  sprintId?: string;
  selectedDocument?: { deliverableId: string; submissionId: string };
  /** The conversation this call belongs to; write approvals are bound to it. */
  conversationId: string;
  signal: AbortSignal;
  /**
   * Set only by AgentService when the user pressed the approval button for exactly this call.
   * Never derived from model output, so a tool call the model makes on its own cannot carry it.
   */
  approvedCall?: { callId: string; approvalId: string; binding: string };
  /** Registers citable sources and returns their [n] numbers, which stay the same for the whole conversation. */
  addSources(sources: Omit<AgentSource, 'id'>[]): Promise<number[]>;
}

export interface ToolOutput {
  /** What the model sees. Keep it compact; external text is untrusted data. */
  content: string;
  /** Optional short status for the UI, e.g. "5 results". */
  note?: string;
  /** PNG images to pass to a vision-capable model alongside the text content. */
  images?: Array<{ base64: string; mimeType: string }>;
}

/** Which CMS file an approval is about, as the user sees it. Resolved by the server, never by the model. */
export type ApprovalTarget = {
  deliverable: string;
  file: string;
  version: number;
  submittedAt: string;
  /** First 12 hex characters of the reviewed document or deck hash. */
  snapshot: string;
  /** Section the write will change, resolved on the server (edits only); never the model's own label. */
  section?: string;
  /** Server-only identity of the resolved file. Stored with the approval and rechecked when posting; never sent to the browser or the model. */
  binding: string;
};

/** What the user is asked to approve: what will be written, and where. */
export interface ApprovalPreview {
  summary: string;
  items: { where: string; text: string }[];
}

export interface AgentTool<Input extends z.ZodType = z.ZodType> {
  /** snake_case name the model calls. */
  readonly name: string;
  /** Tells the model when to use the tool. */
  readonly description: string;
  /** Validates the model's arguments; also generates the JSON schema sent to the model. */
  readonly input: Input;
  /**
   * True only for tools that return OTCR's own instructions (load_skill). Their output is
   * passed through for the model to follow; every other tool's output is wrapped as untrusted
   * data (tool-content.ts). A boundary setting: don't set it on a tool that returns external
   * or user-written text.
   */
  readonly returnsInstructions?: boolean;
  /** Largest output passed to the model; longer output is cut. Default 30,000 characters. */
  readonly maxOutputChars?: number;
  /** False hides the tool from the model (e.g. missing API key). Default true. */
  isAvailable?(): boolean | Promise<boolean>;
  /**
   * True for tools that write to an external system. The registry never runs them for a call the
   * model made on its own: it stores the call, asks the user to approve it, and runs the stored
   * call only for the user's approval (see WriteApprovals). Needs describeForApproval.
   */
  readonly requiresApproval?: boolean;
  /**
   * Permission checks that should fail before the user is shown an approval button, and the
   * CMS file the approval is about. Never writes. Comment tools read only the CMS database; edit
   * tools also read the file, to check the edit still fits it.
   * Required with requiresApproval. Runs again when the approved call runs, and the write is
   * refused if the binding no longer matches.
   */
  prepareApproval?(input: z.infer<Input>, ctx: ToolContext): Promise<ApprovalTarget>;
  describeForApproval?(input: z.infer<Input>): ApprovalPreview;
  /** Short progress label for the sidebar, e.g. `Searching the web for "x"`. */
  label(input: z.infer<Input>): string;
  run(input: z.infer<Input>, ctx: ToolContext): Promise<ToolOutput>;
}

/** An expected tool failure: `note` is shown to the user, `modelMessage` is returned to the model. */
export class ToolFailure extends Error {
  constructor(readonly note: string, readonly modelMessage: string) {
    super(note);
  }
}
