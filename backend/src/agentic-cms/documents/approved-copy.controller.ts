import { BadRequestException, Controller, ForbiddenException, Get, Header, NotFoundException, Param, Post, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { createHash } from 'node:crypto';
import { GetUser } from '../../common/get-user.decorator';
import { PrismaService } from '../../prisma/prisma.service';
import { SlideSubmissionsService } from '../../slide-submissions/slide-submissions.service';
import { CmsReadAccessService, type CmsReader } from '../authorization/cms-read-access.service';

type Target = { projectId: string; deliverableId: string; submissionId: string };
const limit = 10 * 1024 * 1024;
const receipt = { sha256: true, approvedAt: true, approvedById: true } as const;

@Controller('agentic-cms/projects/:projectId/deliverables/:deliverableId/submissions/:submissionId/approved-copy')
export class ApprovedCopyController {
  constructor(private readonly prisma: PrismaService, private readonly access: CmsReadAccessService, private readonly submissions: SlideSubmissionsService) {}

  private async target(user: CmsReader, ids: Target) {
    await this.access.assertDeliverableAccess(user, ids.projectId, ids.deliverableId);
    return this.prisma.submission.findFirst({
      where: { id: ids.submissionId, deliverableId: ids.deliverableId, deliverable: { projectId: ids.projectId,
        project: { name: 'AI Review E2E', demoApprovalScope: { isNot: null } } } },
      select: { status: true, approvedCopy: { select: receipt } },
    });
  }

  @Get()
  @Header('Cache-Control', 'private, no-store')
  async status(@Param() ids: Target, @GetUser() user: CmsReader) {
    const target = await this.target(user, ids);
    if (!target) return { enabled: false };
    return { enabled: true, copy: target.approvedCopy, canApprove: target.status === 'PENDING_REVIEW' && !target.approvedCopy && await this.access.canWriteContext(user, ids.projectId) };
  }

  @Get('file')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  async download(@Param() ids: Target, @GetUser() user: CmsReader) {
    if (!(await this.target(user, ids))?.approvedCopy) throw new NotFoundException();
    const stored = await this.prisma.approvedSubmissionCopy.findUniqueOrThrow({ where: { submissionId: ids.submissionId }, select: { pdf: true } });
    return new StreamableFile(stored.pdf, { type: 'application/pdf', disposition: 'attachment; filename="approved-copy.pdf"' });
  }

  @Post()
  @Header('Cache-Control', 'private, no-store')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: limit, files: 1, fields: 0, parts: 2 } }))
  async approve(@Param() ids: Target, @GetUser() user: CmsReader, @UploadedFile() file?: { buffer: Buffer }) {
    if (user.role !== 'ADMIN' && user.role !== 'PM' && user.role !== 'LC') throw new ForbiddenException();
    await this.access.assertDocumentAccess(user, ids, 'edit');
    if (!await this.target(user, ids)) throw new NotFoundException();
    if (!file?.buffer || file.buffer.length > limit || file.buffer.subarray(0, 5).toString() !== '%PDF-') {
      throw new BadRequestException('Choose the reviewed PDF export (up to 10 MB).');
    }
    const sha256 = createHash('sha256').update(file.buffer).digest('hex');
    await this.submissions.approveSubmission(ids.submissionId, user.id, user.role, { pdf: new Uint8Array(file.buffer), sha256, projectId: ids.projectId });
    return { sha256 };
  }
}
