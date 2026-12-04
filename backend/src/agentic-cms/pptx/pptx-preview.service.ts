import {
  BadRequestException, ForbiddenException, HttpException, Injectable, Logger, NotFoundException, ServiceUnavailableException,
} from '@nestjs/common';
import { ToolFailure } from '../tools/tool.types';
import { GraphError, MicrosoftGraphService } from './microsoft-graph.service';
import { PptxRequest, PptxSubmissionService, PptxTarget } from './pptx-submission.service';

const fail = (Exception: new (body: object) => HttpException, code: string, message: string) => new Exception({ code, message });

const unsupported = () => fail(BadRequestException, 'DECK_PREVIEW_UNSUPPORTED',
  'Only PowerPoint (.pptx) files shared from OneDrive for Business or SharePoint can be previewed here.');

/**
 * Creates a link to Microsoft's view-only viewer for a submitted deck.
 *
 * TREAT THE LINK LIKE A PASSWORD. It contains a token, and anyone who has it can see the deck without
 * signing in until it expires (about 5 minutes when tested). Never log, store or cache it. A preview
 * that is already open can stay on screen after that. It shows what the bot's Microsoft account can
 * open, so the CMS check here decides who may see the deck, not the viewer's own Microsoft access.
 */
@Injectable()
export class PptxPreviewService {
  private readonly log = new Logger('PptxPreview');

  constructor(
    private readonly graph: MicrosoftGraphService,
    private readonly submissions: PptxSubmissionService,
  ) {}

  async create(input: PptxTarget, ctx: PptxRequest): Promise<{ url: string }> {
    try {
      const submission = await this.submissions.find(input, ctx, 'view');
      if (!this.graph.isConfigured()) throw fail(ServiceUnavailableException, 'DECK_PREVIEW_NOT_CONFIGURED', 'PowerPoint previews are not set up on this server.');
      // Graph can preview only OneDrive for Business and SharePoint files.
      if (!isSharePointLink(submission.fileUrl)) throw unsupported();

      const ref = await this.graph.resolveLink(submission.fileUrl, ctx.signal);
      this.submissions.check(ctx);
      if (!/\.pptx$/i.test(await this.graph.fileName(ref, ctx.signal))) throw unsupported();

      // Creating the link gives access to the deck, so recheck access, the link and the flag just before it...
      await this.assertUnchanged(input, ctx, submission.fileUrl);
      const url = await this.graph.createPreviewLink(ref, ctx.signal);
      // ...and again before handing it over.
      await this.assertUnchanged(input, ctx, submission.fileUrl);
      return { url };
    } catch (error) {
      throw this.toHttp(error, ctx);
    }
  }

  private async assertUnchanged(input: PptxTarget, ctx: PptxRequest, fileUrl: string): Promise<void> {
    if ((await this.submissions.find(input, ctx, 'view')).fileUrl !== fileUrl) {
      throw fail(ServiceUnavailableException, 'DECK_PREVIEW_CHANGED', 'The submission link just changed. Refresh the preview.');
    }
  }

  private toHttp(error: unknown, ctx: PptxRequest): unknown {
    if (error instanceof HttpException || ctx.signal.aborted) return error;
    if (error instanceof ToolFailure) {
      return fail(NotFoundException, 'NOT_FOUND_OR_FORBIDDEN', 'The requested CMS record is unavailable.');
    }
    if (error instanceof GraphError) {
      if (error.code === 'FORBIDDEN' || error.code === 'NOT_FOUND') {
        return fail(ForbiddenException, 'DECK_PREVIEW_NO_ACCESS', 'The bot’s Microsoft account cannot open this deck. Check the link and ask the owner to share the deck with it.');
      }
      if (error.code === 'NOT_CONFIGURED' || error.code === 'AUTH_FAILED') {
        return fail(ServiceUnavailableException, 'DECK_PREVIEW_NOT_CONFIGURED', 'PowerPoint previews are not set up correctly on this server.');
      }
    } else {
      // The class only: a message could contain the link.
      this.log.warn(`Could not create a deck preview: ${error instanceof Error ? error.name : typeof error}`);
    }
    return fail(ServiceUnavailableException, 'DECK_PREVIEW_UNAVAILABLE', 'Microsoft could not create a preview. Try again in a moment, or open the deck in PowerPoint.');
  }
}

function isSharePointLink(value: string): boolean {
  try {
    return new URL(value).hostname.endsWith('.sharepoint.com');
  } catch {
    return false;
  }
}
