import { BadRequestException, ForbiddenException, HttpException } from '@nestjs/common';
import { z } from 'zod';
import type { AgentUser } from '../agent/agent.types';
import { GoogleDocEditTools } from './google-doc-edit.tools';
import { ToolFailure } from './tool.types';
import type { AgentTool, ToolContext } from './tool.types';

const user = { id: 'u1', email: 'pm@x.test', role: 'PM' } as unknown as AgentUser;
const ctxFor = (over: Partial<ToolContext> = {}): ToolContext => ({
  user, projectId: 'selected', conversationId: 'conv1', signal: new AbortController().signal, addSources: async () => [], ...over,
});
const output = { schemaVersion: '1', saved: true, reason: null, documentId: 'abc', revisionId: 'r2', textHash: 'sha256:bb', section: { tabId: 't.0', headingId: null, title: 'Findings', relocated: false }, paragraph: 'beta new' };
const args = { deliverableId: 'd1', submissionId: 's1', target: { tabId: 't.0', title: 'Findings' }, op: 'replace', quote: 'beta old', text: 'beta new', revisionId: 'r1' };

function setup(configured = true) {
  const edits = {
    editApprovalTarget: jest.fn(async () => ({ deliverable: 'D', file: 'F', version: 1, submittedAt: 'x', snapshot: 'a', binding: 'b' })),
    edit: jest.fn<Promise<typeof output>, unknown[]>(async () => output),
  };
  const tools = new GoogleDocEditTools(edits as never, { isConfigured: () => configured } as never);
  return { edits, tool: tools.tools[0] as AgentTool };
}

describe('GoogleDocEditTools', () => {
  it('is hidden when the Docs client is not configured', async () => {
    expect(await setup(false).tool.isAvailable!()).toBe(false);
    expect(await setup(true).tool.isAvailable!()).toBe(true);
  });

  it('requires approval and takes no projectId from the model', () => {
    const { tool } = setup();
    expect(tool.requiresApproval).toBe(true);
    expect(JSON.stringify(z.toJSONSchema(tool.input))).not.toContain('projectId');
    expect(() => tool.input.parse({ ...args, projectId: 'other' })).toThrow();
  });

  it('prepares the approval and runs the edit with the request project, not the model\'s', async () => {
    const { tool, edits } = setup();
    const input = tool.input.parse(args);
    await tool.prepareApproval!(input, ctxFor());
    expect(edits.editApprovalTarget).toHaveBeenCalledWith(user, expect.objectContaining({ projectId: 'selected', revisionId: 'r1' }));
    expect(edits.edit).not.toHaveBeenCalled();
    const result = await tool.run(input, ctxFor());
    expect(edits.edit).toHaveBeenCalledWith(user, expect.objectContaining({ projectId: 'selected', quote: 'beta old' }), expect.anything());
    expect(JSON.parse(result.content).saved).toBe(true);
    expect(result.note).toBe('Edit saved');
  });

  it('never labels the card with the model-supplied section title', () => {
    const { tool } = setup();
    const card = tool.describeForApproval!(tool.input.parse({ ...args, target: { ...args.target, title: 'Somewhere else' } }));
    expect(JSON.stringify(card)).not.toContain('Somewhere else');
  });

  it('shows quote and new text on the card', () => {
    const { tool } = setup();
    expect(tool.describeForApproval!(tool.input.parse(args))).toEqual({
      summary: 'Replace text in the Google Doc',
      items: [{ where: 'Before', text: 'beta old' }, { where: 'After', text: 'beta new' }],
    });
    expect(tool.describeForApproval!(tool.input.parse({ ...args, op: 'append', quote: undefined, text: 'More.' }))).toEqual({
      summary: 'Add a paragraph to the Google Doc',
      items: [{ where: 'New paragraph at the end of the section', text: 'More.' }],
    });
  });

  it('passes the edit error codes through as tool failures with the service message', async () => {
    const { tool, edits } = setup();
    edits.edit.mockRejectedValueOnce(new HttpException({ code: 'DOC_CHANGED', message: 'The document changed. Read it again.' }, 409));
    await expect(tool.run(tool.input.parse(args), ctxFor())).rejects.toMatchObject({ note: 'Document changed', modelMessage: 'The document changed. Read it again.' });
    edits.editApprovalTarget.mockRejectedValueOnce(new HttpException({ code: 'QUOTE_AMBIGUOUS', message: 'Quote occurs twice.' }, 422));
    await expect(tool.prepareApproval!(tool.input.parse(args), ctxFor())).rejects.toBeInstanceOf(ToolFailure);
  });

  it('hides unknown errors from the model', async () => {
    const { tool, edits } = setup();
    edits.edit.mockRejectedValueOnce(new ForbiddenException({ code: 'SECRET', message: 'token abc123' }));
    const failure = await tool.run(tool.input.parse(args), ctxFor()).catch((e) => e);
    expect(failure).toBeInstanceOf(ToolFailure);
    expect(failure.modelMessage).not.toContain('abc123');
    edits.edit.mockRejectedValueOnce(new BadRequestException());
    await expect(tool.run(tool.input.parse(args), ctxFor())).rejects.toBeInstanceOf(ToolFailure);
  });

  it('does not edit once the request was aborted', async () => {
    const { tool, edits } = setup();
    const abort = new AbortController();
    abort.abort();
    await expect(tool.run(tool.input.parse(args), ctxFor({ signal: abort.signal }))).rejects.toBeDefined();
    expect(edits.edit).not.toHaveBeenCalled();
  });
});
