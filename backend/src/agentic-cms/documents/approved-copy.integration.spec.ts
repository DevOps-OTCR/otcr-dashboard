import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID, createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Pool } from 'pg';
import { FeatureFlagsService } from '../../feature-flags/feature-flags.service';
import { NotificationsService } from '../../notifications/notifications.service';
import { PrismaService } from '../../prisma/prisma.service';
import { SlideSubmissionsService } from '../../slide-submissions/slide-submissions.service';
import { CmsReadAccessService, type CmsReader } from '../authorization/cms-read-access.service';
import { ApprovedCopyController } from './approved-copy.controller';

const url = process.env.CMS_READ_TEST_DATABASE_URL;
(url ? describe : describe.skip)('approved PDF through HTTP and migrated Postgres', () => {
  const schema = 'approved_copy_' + randomUUID().replaceAll('-', '');
  let pool: Pool, db: PrismaClient, app: INestApplication, root: string, slides: SlideSubmissionsService;
  let enabled = true;
  const pm: CmsReader = { id: 'pm', role: 'PM', email: 'pm@example.test' };
  const consultant: CmsReader = { id: 'c', role: 'CONSULTANT', email: 'c@example.test' };
  const pdf = '%PDF-1.4\nFictional approved export\n%%EOF';
  const receipt = createHash('sha256').update(pdf).digest('hex');

  beforeAll(async () => {
    if (!url || !['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname)) throw new Error('Local test database required');
    pool = new Pool({ connectionString: url, options: '-c search_path=' + schema });
    await pool.query('CREATE SCHEMA "' + schema + '"');
    const migrations = join(__dirname, '../../../prisma/migrations');
    db = new PrismaClient({ adapter: new PrismaPg(pool, { schema }) });
    for (const migration of readdirSync(migrations).filter(n => /^\d/.test(n)).sort()) {
      if (migration === '20261205010000_demo_approved_copy') {
        await db.user.createMany({ data: [pm, consultant] });
        await db.project.create({ data: { id: 'demo', name: 'AI Review E2E', pmId: pm.id, startDate: new Date() } });
      }
      await pool.query(readFileSync(join(migrations, migration, 'migration.sql'), 'utf8'));
    }
    if (new URL(url).pathname !== '/otcr_staging') {
      // The production migration never enrolls a project in a differently named database.
      expect(await db.demoApprovalScope.count()).toBe(0);
      await db.demoApprovalScope.create({ data: { singleton: 1, projectId: 'demo' } });
    }
    expect((await db.demoApprovalScope.findUniqueOrThrow({ where: { singleton: 1 } })).projectId).toBe('demo');
    // Same display name created after enrollment must never acquire retention rights.
    await db.project.create({ data: { id: 'other', name: 'AI Review E2E', pmId: pm.id, startDate: new Date() } });
    await db.projectMember.create({ data: { projectId: 'demo', userId: consultant.id } });
    for (const id of ['demo', 'other']) {
      const deliverableId = 'd-' + id;
      const sprint = await db.sprint.create({ data: { projectId: id, sequenceNumber: 1, label: 'Demo', status: 'RELEASED', weekStartDate: new Date(), weekEndDate: new Date() } });
      await db.deliverable.create({ data: { id: deliverableId, projectId: id, sprintId: sprint.id, title: 'Fictional', deadline: new Date(), type: 'PRESENTATION' } });
      await db.submission.create({ data: { id: 's-' + id, deliverableId, userId: consultant.id, fileName: 'Working deck', fileUrl: 'https://example.test/working', fileSize: 0 } });
    }
    const flags = new FeatureFlagsService({ get: (k: string) => k === 'AGENTIC_CMS_ENABLED' && enabled ? 'true' : '' } as ConfigService);
    const prisma = db as unknown as PrismaService;
    slides = new SlideSubmissionsService(prisma, { queueNotification: jest.fn() } as unknown as NotificationsService, flags);
    const mod = await Test.createTestingModule({ controllers: [ApprovedCopyController], providers: [
      { provide: PrismaService, useValue: prisma }, { provide: SlideSubmissionsService, useValue: slides },
      { provide: CmsReadAccessService, useValue: new CmsReadAccessService(prisma, flags) },
    ] }).compile();
    app = mod.createNestApplication();
    app.useGlobalGuards({ canActivate: ctx => {
      const req = ctx.switchToHttp().getRequest();
      req.user = req.headers['x-test-role'] === 'consultant' ? consultant : pm;
      flags.assertAgenticCmsEnabledFor(req.user.email);
      return true;
    } });
    await app.listen(0, '127.0.0.1');
    root = await app.getUrl();
  });
  afterAll(async () => { await app?.close(); await db?.$disconnect(); if (pool) { await pool.query('DROP SCHEMA "' + schema + '" CASCADE'); await pool.end(); } });

  const endpoint = (id: string) => root + '/agentic-cms/projects/' + id + '/deliverables/d-' + id + '/submissions/s-' + id + '/approved-copy';
  const upload = (id: string, content = pdf, role = 'pm') => {
    const form = new FormData();
    form.append('file', new Blob([content], { type: 'application/pdf' }), 'export.pdf');
    return fetch(endpoint(id), { method: 'POST', body: form, headers: { 'x-test-role': role } });
  };

  it('only retains the exact reviewed file in the bound project and cannot replace it on retry', async () => {
    enabled = false;
    expect((await upload('demo')).status).toBe(404);
    enabled = true;
    expect((await upload('other')).status).toBe(404);
    expect((await upload('demo', pdf, 'consultant')).status).toBe(403);
    expect((await upload('demo', 'not a PDF')).status).toBe(400);
    expect(await db.approvedSubmissionCopy.count()).toBe(0);
    await expect(slides.approveSubmission('s-demo', pm.id, 'PM')).rejects.toMatchObject({ response: { code: 'APPROVE_DEMO_PDF' } });
    const answers = await Promise.all([upload('demo'), upload('demo')]);
    expect(answers.map(r => r.status).sort()).toEqual([201, 409]);
    expect(await db.approvedSubmissionCopy.count()).toBe(1);
    expect((await upload('demo', pdf + 'changed')).status).toBe(409);
    await db.submission.update({ where: { id: 's-demo' }, data: { fileUrl: 'https://example.test/edited-later' } });
    const status = await (await fetch(endpoint('demo'))).json();
    expect(status).toMatchObject({ canApprove: false, copy: { sha256: receipt, approvedById: pm.id } });
    expect(await (await fetch(endpoint('demo') + '/file')).text()).toBe(pdf);
    const reader = { headers: { 'x-test-role': 'consultant' } };
    expect(await (await fetch(endpoint('demo') + '/file', reader)).text()).toBe(pdf);
    await db.projectMember.updateMany({ where: { projectId: 'demo', userId: consultant.id }, data: { leftAt: new Date() } });
    expect((await fetch(endpoint('demo') + '/file', reader)).status).toBe(404);
    expect((await fetch(endpoint('other') + '/file')).status).toBe(404);
    expect((await db.deliverable.findUniqueOrThrow({ where: { id: 'd-demo' } })).status).toBe('APPROVED');
    expect((await db.submission.findUniqueOrThrow({ where: { id: 's-demo' } })).status).toBe('APPROVED');
    // Ordinary approvals still work for other projects with the feature on.
    await slides.approveSubmission('s-other', pm.id, 'PM');
    expect(await db.approvedSubmissionCopy.count()).toBe(1);
  });
});
