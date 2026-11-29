import { createHash } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException, HttpException, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import type * as z from 'zod';
import { FeatureFlagsService } from '../../feature-flags/feature-flags.service';
import { PrismaService } from '../../prisma/prisma.service';
import { CmsReadAccessService, CmsReader } from '../authorization/cms-read-access.service';
import type { ApprovalTarget } from '../tools/tool.types';
import type { EditGoogleDocInput, EditGoogleDocOutput, GoogleDocEditApi, setupSectionsInput, setupSectionsOutput } from './google-doc-edit.contract';
import { documentExtras, findQuote, flattenDocument, GoogleDocument, normalize, textHash } from './google-doc';
import { findSubmissionLink } from './google-doc-review.service';
import { allTabs, appendPlan, bodyParagraphs, ResolvedSection, resolveSection, SectionParagraph } from './google-doc-sections';
import { GoogleDocsClient, GoogleDocsError } from './google-docs.client';

const fail = (Exception: new (body: object) => HttpException, code: string, message: string) => new Exception({ code, message });
const DEFAULT_TAB_TITLE = /^(tab\s*\d*|untitled(\s+tab)?\s*\d*)$/i;

type Link = { submissionId: string; url: string; documentId: string };

/**
 * Edits Google Docs submitted to the CMS: sets up the research tabs, appends to or replaces text in one
 * section, and re-reads the Doc to verify. The Doc link always comes from a CMS submission the user can
 * see, never from tool input. Every Google read and write is preceded by a flag check, and the write is
 * guarded by the revision the edit was based on.
 */
@Injectable()
export class GoogleDocEditService implements GoogleDocEditApi {
  private readonly log = new Logger('GoogleDocEdit');

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: CmsReadAccessService,
    private readonly docs: GoogleDocsClient,
    private readonly flags: FeatureFlagsService,
  ) {}

  async setupSections(user: CmsReader, input: z.infer<typeof setupSectionsInput>, signal?: AbortSignal): Promise<z.infer<typeof setupSectionsOutput>> {
    signal?.throwIfAborted();
    const link = await this.assertEditAccess(user, input);
    let doc = await this.readDoc(user, link, signal);
    const revisionId = this.requireRevision(doc);

    const titles = input.titles;
    const tabs = allTabs(doc);
    const exists = (title: string) => tabs.some((t) => (t.tabProperties?.title ?? '').trim().toLowerCase() === title.trim().toLowerCase());
    const missing = titles.filter((title) => !exists(title));
    const created = new Set(missing.map((title) => title.trim().toLowerCase()));

    if (missing.length) {
      const requests: object[] = [];
      let remaining = missing;
      // A blank, default-named first tab becomes the first missing section; a tab with content is never renamed.
      const first = tabs[0];
      const blank = flattenDocument(doc).filter((p) => p.tabId === first?.tabProperties?.tabId).every((p) => !p.text.trim());
      if (first?.tabProperties?.tabId && DEFAULT_TAB_TITLE.test((first.tabProperties.title ?? '').trim()) && blank) {
        requests.push({ updateDocumentTabProperties: { tabProperties: { tabId: first.tabProperties.tabId, title: missing[0] }, fields: 'title' } });
        remaining = missing.slice(1);
      }
      for (const title of remaining) requests.push({ addDocumentTab: { tabProperties: { title } } });
      await this.write(user, link, requests, revisionId, signal);

      doc = await this.readDoc(user, link, signal);
      const headings: object[] = [];
      for (const title of missing) {
        const tab = this.tabByTitle(doc, title);
        const tabId = tab?.tabProperties?.tabId;
        if (!tabId) throw fail(ServiceUnavailableException, 'DOC_UNAVAILABLE', 'Google Docs is temporarily unavailable.');
        const heading = `${title}\n`;
        headings.push(
          { insertText: { location: { index: 1, tabId }, text: heading } },
          { updateParagraphStyle: { range: { startIndex: 1, endIndex: 1 + heading.length, tabId }, paragraphStyle: { namedStyleType: 'HEADING_1' }, fields: 'namedStyleType' } },
        );
      }
      await this.write(user, link, headings, this.requireRevision(doc), signal);
      doc = await this.readDoc(user, link, signal);
    }

    const sections = titles.map((title) => {
      const tab = this.tabByTitle(doc, title);
      const tabId = tab?.tabProperties?.tabId;
      if (!tabId) throw fail(NotFoundException, 'SECTION_NOT_FOUND', `The Doc has no tab named "${title}".`);
      const resolved = resolveSection(doc, { tabId });
      const heading = resolved.ok ? resolved.section.paragraphs.find((p) => p.style === 'HEADING_1' && p.headingId) : undefined;
      return { title, tabId, headingId: heading?.headingId ?? null, created: created.has(title.trim().toLowerCase()) };
    });
    return { documentId: link.documentId, revisionId: this.requireRevision(doc), sections };
  }

  async editApprovalTarget(user: CmsReader, input: EditGoogleDocInput): Promise<ApprovalTarget> {
    const link = await this.assertEditAccess(user, input);
    const submission = await this.prisma.submission.findFirst({
      where: { id: input.submissionId, deliverableId: input.deliverableId },
      select: { id: true, fileUrl: true, fileName: true, version: true, submittedAt: true, deliverable: { select: { title: true } } },
    });
    if (!submission) throw fail(NotFoundException, 'NOT_FOUND_OR_FORBIDDEN', 'The requested CMS record is unavailable.');
    const doc = await this.readDoc(user, link);
    const revisionId = this.requireRevision(doc);
    if (revisionId !== input.revisionId) throw this.changed();
    // The card names the section the edit will change, as resolved here, never the model's own label.
    const resolution = resolveSection(doc, input.target);
    if (!resolution.ok) throw fail(NotFoundException, 'SECTION_NOT_FOUND', 'That section is not in the Doc (its tab or heading was removed). Check the Doc and pick the section again.');
    const { section } = resolution;
    const sectionLabel = [section.tabTitle, section.headingId ? section.title : null].filter(Boolean).join(' › ') || section.tabId;
    const hash = textHash(flattenDocument(doc), documentExtras(doc));
    return {
      section: section.relocation === 'tab-title' ? `${sectionLabel} (found by tab title)`
        : section.relocation === 'only-heading' ? `${sectionLabel} (heading was retyped; same tab)` : sectionLabel,
      deliverable: submission.deliverable.title,
      file: submission.fileName,
      version: submission.version,
      submittedAt: submission.submittedAt.toISOString(),
      snapshot: hash.replace(/^sha256:/, '').slice(0, 12),
      binding: createHash('sha256').update(JSON.stringify([input.deliverableId, submission.id, submission.fileUrl, submission.version, revisionId])).digest('hex'),
    };
  }

  async edit(user: CmsReader, input: EditGoogleDocInput, signal?: AbortSignal): Promise<EditGoogleDocOutput> {
    signal?.throwIfAborted();
    if (input.op === 'replace') {
      if (!input.quote?.trim()) throw fail(BadRequestException, 'QUOTE_NOT_FOUND', 'Replace needs the exact quote to replace, copied from the section.');
      if (/[\r\n]/.test(input.text)) throw fail(BadRequestException, 'EDIT_TEXT_INVALID', 'Replacement text must be a single line.');
    }
    const link = await this.assertEditAccess(user, input);
    const doc = await this.readDoc(user, link, signal);
    const revisionId = this.requireRevision(doc);

    const resolution = resolveSection(doc, input.target);
    if (!resolution.ok) throw fail(NotFoundException, 'SECTION_NOT_FOUND', 'That section is not in the Doc (its tab or heading was removed). Check the Doc and pick the section again.');
    const section = resolution.section;
    if (revisionId !== input.revisionId) throw this.changed();

    const quote = input.quote ?? '';
    let requests: object[];
    let beforeCount: number;
    if (input.op === 'append') {
      const plan = appendPlan(section, input.text);
      if (!plan) throw fail(NotFoundException, 'SECTION_NOT_FOUND', 'That section has no body to add to.');
      beforeCount = countMatching(section.paragraphs, firstLine(input.text));
      requests = [
        { insertText: { location: { index: plan.index, tabId: section.tabId }, text: plan.text } },
        { updateParagraphStyle: { range: { startIndex: plan.styleStart, endIndex: plan.styleEnd, tabId: section.tabId }, paragraphStyle: { namedStyleType: 'NORMAL_TEXT' }, fields: 'namedStyleType' } },
      ];
    } else {
      const body = bodyParagraphs(section);
      const match = findQuote(body, quote);
      if ('reason' in match) {
        throw match.reason === 'ambiguous'
          ? fail(BadRequestException, 'QUOTE_AMBIGUOUS', 'The quote occurs more than once in this section. Add surrounding words so it matches once.')
          : fail(BadRequestException, 'QUOTE_NOT_FOUND', 'The quote is not in this section. Copy it exactly from the section text.');
      }
      beforeCount = countMatching(body, quote);
      requests = [
        { deleteContentRange: { range: { startIndex: match.startIndex, endIndex: match.endIndex, tabId: section.tabId } } },
        { insertText: { location: { index: match.startIndex, tabId: section.tabId }, text: input.text } },
      ];
    }

    signal?.throwIfAborted();
    this.flags.assertAgenticCmsEnabledFor(user.email); // recheck immediately before the external write
    let uncertain = false;
    try {
      await this.docs.batchUpdate(link.documentId, requests, revisionId, signal);
    } catch (error) {
      if (error instanceof GoogleDocsError && error.reason === 'uncertain') uncertain = true;
      else throw this.toHttp(error, true);
    }
    return this.verify(user, link, input, section, beforeCount, uncertain, signal);
  }

  /** Re-reads the Doc and confirms the edit landed in the target section. Never throws once a write was attempted. */
  private async verify(user: CmsReader, link: Link, input: EditGoogleDocInput, before: ResolvedSection, beforeCount: number, uncertain: boolean, signal?: AbortSignal): Promise<EditGoogleDocOutput> {
    const base = { schemaVersion: '1' as const, documentId: link.documentId };
    const unverified = (over: Partial<EditGoogleDocOutput> = {}): EditGoogleDocOutput => ({
      ...base, saved: false, reason: 'not-verified', revisionId: null, textHash: '', paragraph: null,
      section: { tabId: before.tabId, headingId: before.headingId, title: before.title, relocated: before.relocated }, ...over,
    });
    try {
      this.flags.assertAgenticCmsEnabledFor(user.email);
      const doc = await this.docs.getDocument(link.documentId, signal);
      const resolution = resolveSection(doc, { tabId: before.tabId, headingId: before.headingId ?? undefined });
      const paragraphs = flattenDocument(doc);
      const hash = textHash(paragraphs, documentExtras(doc));
      if (!resolution.ok) return unverified({ revisionId: doc.revisionId ?? null, textHash: hash });
      const section = resolution.section;
      const line = firstLine(input.text);
      const needle = normalize(line);
      const found = section.paragraphs.find((p) => normalize(p.text).includes(needle) && (input.op === 'replace' || normalize(p.text).trim() === needle));
      let ok = Boolean(found) && countMatching(section.paragraphs, line) > (input.op === 'append' ? beforeCount : 0);
      if (ok && input.op === 'append' && found && /^(HEADING_\d|TITLE)$/.test(found.style)) ok = false; // inherited a heading style
      if (ok && input.op === 'replace') {
        // The old quote must be gone, unless the new text still contains it.
        const quote = normalize((input.quote ?? '').trim());
        const stillThere = countMatching(bodyParagraphs(section), quote) >= beforeCount;
        if (stillThere && !normalize(input.text).includes(quote)) ok = false;
      }
      if (!ok) return unverified({ revisionId: doc.revisionId ?? null, textHash: hash, section: { tabId: section.tabId, headingId: section.headingId, title: section.title, relocated: before.relocated } });
      return {
        ...base, saved: true, reason: null, revisionId: doc.revisionId ?? null, textHash: hash,
        section: { tabId: section.tabId, headingId: section.headingId, title: section.title, relocated: before.relocated },
        paragraph: found?.text ?? null,
      };
    } catch (error) {
      this.log.warn(`Could not verify a Google Doc edit${uncertain ? ' after an unconfirmed write' : ''}: ${error instanceof Error ? error.name : typeof error}`);
      return unverified();
    }
  }

  private async assertEditAccess(user: CmsReader, input: { projectId: string; deliverableId: string; submissionId: string }): Promise<Link> {
    // Editing is a reviewer action: same roles that may post comments (admin, LC, the project's PM).
    await this.access.assertContextWrite(user, input.projectId);
    await this.access.assertDeliverableAccess(user, input.projectId, input.deliverableId);
    return findSubmissionLink(this.prisma, input);
  }

  private async readDoc(user: CmsReader, link: Link, signal?: AbortSignal): Promise<GoogleDocument> {
    signal?.throwIfAborted();
    this.flags.assertAgenticCmsEnabledFor(user.email);
    if (!this.docs.isConfigured()) throw fail(ServiceUnavailableException, 'DOC_NOT_CONFIGURED', 'Google Docs editing is not set up on this server.');
    let doc: GoogleDocument;
    try {
      doc = await this.docs.getDocument(link.documentId, signal);
    } catch (error) {
      signal?.throwIfAborted();
      throw this.toHttp(error, false);
    }
    signal?.throwIfAborted();
    this.flags.assertAgenticCmsEnabledFor(user.email);
    return doc;
  }

  /** A write guarded by the revision just read, with the flag rechecked immediately before it. */
  private async write(user: CmsReader, link: Link, requests: object[], revisionId: string, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    this.flags.assertAgenticCmsEnabledFor(user.email);
    try {
      await this.docs.batchUpdate(link.documentId, requests, revisionId, signal);
    } catch (error) {
      throw this.toHttp(error, true);
    }
  }

  /** Commenters and Viewers get no revisionId, so the stale-write guard cannot work: refuse. */
  private requireRevision(doc: GoogleDocument): string {
    if (!doc.revisionId) {
      throw fail(ForbiddenException, 'DOC_NO_EDIT_ACCESS', `The bot can read this Doc but cannot edit it. Ask the owner to share it with ${this.docs.serviceAccountEmail()} as Editor.`);
    }
    return doc.revisionId;
  }

  private tabByTitle(doc: GoogleDocument, title: string) {
    const matches = allTabs(doc).filter((t) => (t.tabProperties?.title ?? '').trim().toLowerCase() === title.trim().toLowerCase());
    return matches.length === 1 ? matches[0] : undefined;
  }

  private changed(): HttpException {
    return fail(ConflictException, 'DOC_CHANGED', 'The Doc changed since it was read (a consultant may be editing). Read it again and re-propose the edit.');
  }

  private toHttp(error: unknown, write: boolean): HttpException {
    if (!(error instanceof GoogleDocsError)) return fail(ServiceUnavailableException, 'DOC_UNAVAILABLE', 'Google Docs is temporarily unavailable.');
    const bot = this.docs.serviceAccountEmail();
    switch (error.reason) {
      case 'revision_mismatch':
        return this.changed();
      case 'no_access':
      case 'forbidden':
        return write
          ? fail(ForbiddenException, 'DOC_NO_EDIT_ACCESS', `The bot cannot edit this Doc. Ask the owner to share it with ${bot} as Editor.`)
          : fail(ForbiddenException, 'DOC_NO_ACCESS', `The bot cannot open this document. Check the link, then share the doc with ${bot} as Editor and try again.`);
      case 'not_configured':
      case 'auth':
        return fail(ServiceUnavailableException, 'DOC_NOT_CONFIGURED', 'Google Docs editing is not set up correctly on this server.');
      default:
        return fail(ServiceUnavailableException, 'DOC_UNAVAILABLE', 'Google Docs is temporarily unavailable.');
    }
  }
}

/** Paragraphs whose text contains the needle (quote-normalised). */
function countMatching(paragraphs: SectionParagraph[], needle: string): number {
  const n = normalize(needle.trim());
  if (!n) return 0;
  return paragraphs.filter((p) => normalize(p.text).includes(n)).length;
}

const firstLine = (text: string) => text.split('\n').map((l) => l.trim()).find(Boolean) ?? '';
