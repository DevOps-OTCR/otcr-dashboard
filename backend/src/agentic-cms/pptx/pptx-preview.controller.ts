import { Body, Controller, HttpCode, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { GetUser } from '../../common/get-user.decorator';
import type { CmsReader } from '../authorization/cms-read-access.service';
import { PptxPreviewService } from './pptx-preview.service';

const ID = /^[^\p{Cc}\p{Zl}\p{Zp}]+$/u;

export class PptxPreviewDto {
  @IsString() @MinLength(1) @MaxLength(200) @Matches(ID)
  projectId!: string;

  @IsString() @MinLength(1) @MaxLength(200) @Matches(ID)
  deliverableId!: string;

  @IsString() @MinLength(1) @MaxLength(200) @Matches(ID)
  submissionId!: string;
}

// The global AgenticCmsGuard checks the release flag, sign-in and pilot allowlist for this route.
@Controller('agentic-cms/pptx')
export class PptxPreviewController {
  constructor(private readonly previews: PptxPreviewService) {}

  /**
   * Returns a short-lived viewer link for one submission. This is a POST, with IDs in the body, because
   * each call creates a new link that gives access to the deck. Browsers and proxies must not cache it.
   */
  @Post('preview')
  @HttpCode(200)
  async preview(@Body() dto: PptxPreviewDto, @GetUser() user: CmsReader, @Res({ passthrough: true }) res: Response) {
    res.setHeader('Cache-Control', 'no-store');
    const abort = new AbortController();
    res.on('close', () => { if (!res.writableEnded) abort.abort(); });
    return this.previews.create(
      { deliverableId: dto.deliverableId, submissionId: dto.submissionId },
      { user, projectId: dto.projectId, signal: abort.signal },
    );
  }
}
