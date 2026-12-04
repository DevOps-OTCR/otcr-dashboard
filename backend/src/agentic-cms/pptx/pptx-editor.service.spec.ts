import { XMLValidator } from 'fast-xml-parser';
import { partsOf, run, sp, templateDeck, TemplateDeckOptions } from './__fixtures__/template-deck';
import { PptxCommentWriterService } from './pptx-comment-writer.service';
import { EditPptxInput, editPptxInput, sourceLine } from './pptx-edit.contract';
import { PptxEditorService } from './pptx-editor.service';
import { PptxReaderService } from './pptx-reader.service';

const editor = new PptxEditorService();
const reader = new PptxReaderService();
const base = { deliverableId: 'd1', submissionId: 's1', deckVersion: 'a41f09c27be3' };
type Change = { shapeId: string; before: string; after: string };
const revise = (changes: Change[], slideId = '300') => editPptxInput.parse({ ...base, op: 'revise_slide', slideId, changes });
const addInput = { ...base, op: 'add_slide', afterSlideId: '256', layoutId: 'slideLayout2', title: 'Riders want closer chargers', text: ['First', 'Second'], source: 'Campus survey, 2026' };
const add = (over: object = {}): EditPptxInput => editPptxInput.parse({ ...addInput, ...over });
const codeOf = (promise: Promise<unknown>) => promise.then(() => 'ALLOWED', (error) => error.code);

/** Paths whose content differs, or that were added or removed. */
async function changedParts(before: Buffer, after: Buffer) {
  const [a, b] = [await partsOf(before), await partsOf(after)];
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((path) => a[path] !== b[path]).sort();
}
const withShape = (paragraphs: string, options: TemplateDeckOptions = {}) => templateDeck({ shapes: sp(3, '', paragraphs), ...options });
async function reviseShape(paragraphs: string, before: string, after: string) {
  const out = await editor.apply(await withShape(paragraphs), revise([{ shapeId: '3', before, after }]));
  return (await partsOf(out.buffer))['ppt/slides/slide2.xml'];
}

describe('PptxEditorService: revising a slide', () => {
  it('fills a cover title split across runs that differ only in editing marks', async () => {
    const deck = await templateDeck();
    const out = await editor.apply(deck, revise([{ shapeId: '49', before: 'Sample Workstream Title', after: 'Sizing & Entry <EU>' }], '256'));
    expect(out).toMatchObject({ slideId: '256', label: 'Slide 1 › Title' });
    expect((await reader.extractDeck(out.buffer)).slides[0].title).toBe('Sizing & Entry <EU>');
    expect(await changedParts(deck, out.buffer)).toEqual(['ppt/slides/slide1.xml']);
    expect((await partsOf(out.buffer))['ppt/slides/slide1.xml']).toContain('<a:t>Sizing &amp; Entry &lt;EU&gt;</a:t></a:r><a:endParaRPr/>');
  });

  it('fills an empty shape with the formatting stored for new text', async () => {
    expect(await reviseShape('<a:p><a:pPr algn="r"/><a:endParaRPr lang="en-US" sz="1200"><a:latin typeface="Arial"/></a:endParaRPr></a:p>', '', 'New'))
      .toContain('<a:pPr algn="r"/><a:r><a:rPr lang="en-US" sz="1200"><a:latin typeface="Arial"/></a:rPr><a:t>New</a:t></a:r><a:endParaRPr');
    expect(await reviseShape('<a:p/>', '', 'New')).toContain('<a:p><a:r><a:t>New</a:t></a:r></a:p>');
  });

  it('replaces only the matched words and keeps the run formatting around them', async () => {
    const bold = '<a:rPr lang="en-US" b="1"/>';
    const xml = await reviseShape(`<a:p>${run('Growth was 12% in ', '<a:rPr lang="en-US"/>')}${run('Q3 2026', bold)}</a:p>`, '12%', '14%');
    expect(xml).toContain(`${run('Growth was 14% in ')}${run('Q3 2026', bold)}`);
  });

  it('matches escaped text as the reader shows it, and writes a dollar sign literally', async () => {
    expect(await reviseShape(`<a:p>${run('R&amp;D &lt; $1')}</a:p>`, 'R&D < $1', "$& $1 $'")).toContain('<a:t>$&amp; $1 $&apos;</a:t>');
  });

  it.each([
    ['bold and regular text', `<a:p>${run('Plain ')}${run('bold', '<a:rPr b="1"/>')}</a:p>`, 'Plain bold', 'FORMAT_UNSUPPORTED'],
    ['a line break', `<a:p>${run('One')}<a:br/>${run('Two')}</a:p>`, 'One\nTwo', 'FORMAT_UNSUPPORTED'],
    ['an automatic field', '<a:p><a:fld id="{1}" type="slidenum"><a:t>84</a:t></a:fld></a:p>', '84', 'FORMAT_UNSUPPORTED'],
    ['a link', `<a:p>${run('Site', '<a:rPr><a:hlinkClick r:id="rId9"/></a:rPr>')}</a:p>`, 'Site', 'FORMAT_UNSUPPORTED'],
    ['text across paragraphs', `<a:p>${run('One')}</a:p><a:p>${run('Two')}</a:p>`, 'One\nTwo', 'TEXT_NOT_FOUND'],
    ['text that is not there', `<a:p>${run('One')}</a:p>`, 'Two', 'TEXT_NOT_FOUND'],
    ['text that repeats', `<a:p>${run('Two')}</a:p><a:p>${run('Two')}</a:p>`, 'Two', 'TEXT_AMBIGUOUS'],
    ['text that overlaps itself', `<a:p>${run('aaa')}</a:p>`, 'aa', 'TEXT_AMBIGUOUS'],
    ['an empty match on a shape with text', `<a:p>${run('One')}</a:p>`, '', 'TEXT_NOT_FOUND'],
  ])('refuses %s', async (_name, paragraphs, before, code) => {
    expect(await codeOf(editor.apply(await withShape(paragraphs), revise([{ shapeId: '3', before, after: 'New' }])))).toBe(code);
  });

  it('makes every change or none, always against the original text', async () => {
    const deck = await templateDeck();
    const out = await editor.apply(deck, revise([
      { shapeId: '2', before: 'Old title', after: 'New title' }, { shapeId: '3', before: 'Second', after: 'Third' },
    ]));
    expect(out.label).toBe('Slide 2 › Title, Shape 3');
    expect((await reader.extractDeck(out.buffer)).slides[1].shapes.map((shape) => shape.text)).toEqual(['New title', 'First point\nThird point']);

    const attempt = (...changes: Change[]) => codeOf(editor.apply(deck, revise(changes)));
    expect(await attempt({ shapeId: '2', before: 'Old title', after: 'New title' }, { shapeId: '3', before: 'Missing', after: 'x' })).toBe('TEXT_NOT_FOUND');
    expect(await attempt({ shapeId: '2', before: 'Old', after: 'Fresh' }, { shapeId: '2', before: 'Fresh', after: 'x' })).toBe('TEXT_NOT_FOUND');
    expect(await attempt({ shapeId: '2', before: 'Old', after: 'x' }, { shapeId: '2', before: 'title', after: 'y' })).toBe('FORMAT_UNSUPPORTED');
  });

  it('refuses two fills of the same empty shape', async () => {
    const deck = await withShape('<a:p></a:p>');
    expect(await codeOf(editor.apply(deck, revise([{ shapeId: '3', before: '', after: 'a' }, { shapeId: '3', before: '', after: 'b' }])))).toBe('FORMAT_UNSUPPORTED');
  });

  it('edits text inside a group, and refuses missing, duplicate and non-text targets', async () => {
    const text = `<a:p>${run('One')}</a:p>`;
    const change = (shapeId: string) => revise([{ shapeId, before: 'One', after: 'Two' }]);
    const grouped = await templateDeck({ shapes: `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="9" name=""/></p:nvGrpSpPr>${sp(3, '', text)}</p:grpSp>` });
    expect((await editor.apply(grouped, change('3'))).label).toBe('Slide 2 › Shape 3');
    expect(await codeOf(editor.apply(grouped, change('9')))).toBe('TARGET_NOT_FOUND');
    expect(await codeOf(editor.apply(grouped, revise([{ shapeId: '3', before: 'One', after: 'Two' }], '999')))).toBe('TARGET_NOT_FOUND');
    expect(await codeOf(editor.apply(await templateDeck({ shapes: sp(3, '', text) + sp(3, '', text) }), change('3')))).toBe('FORMAT_UNSUPPORTED');
  });
});

describe('PptxEditorService: adding a slide', () => {
  it('lists only layouts with one title and room for the text and source', async () => {
    expect(await editor.listLayouts(await templateDeck())).toEqual([{ layoutId: 'slideLayout2', name: 'Title & Content', usedBySlides: 1 }]);
    // A content placeholder where the text box would go means it would cover it.
    const crowded = await templateDeck({ replace: [{ path: 'ppt/slideLayouts/slideLayout2.xml', from: 'y="856084"', to: 'y="3000000"' }] });
    expect(await editor.listLayouts(crowded)).toEqual([]);
  });

  // PowerPoint removes an unpreserved layout with the last slide that uses it, so a trimmed OTCR deck
  // can be left with only its simpler layout: a title and a page number.
  const LAYOUT = 'ppt/slideLayouts/slideLayout2.xml';
  const simpler = (...extra: { path: string; from: string; to: string }[]) => templateDeck({ replace: [
    { path: LAYOUT, from: sp(3, '<p:ph type="body" idx="1"/>', '<a:p/>', [25661, 856084, 11914886, 406400]), to: '' },
    { path: LAYOUT, from: sp(4, '<p:ph type="body" idx="2"/>', '<a:p/>', [27273, 6467650, 4051300, 352425]), to: '' },
    ...extra,
  ] });

  it('adds the source as a text box when the layout has no source placeholder', async () => {
    const deck = await simpler();
    expect(await editor.listLayouts(deck)).toEqual([{ layoutId: 'slideLayout2', name: 'Title & Content', usedBySlides: 1 }]);
    const out = await editor.apply(deck, add());
    const { slides } = await reader.extractDeck(out.buffer);
    expect(slides[1].shapes.map(({ name, type, text }) => [name, type, text])).toEqual([
      ['Title', 'title', 'Riders want closer chargers'], ['Finding', 'other', 'First\nSecond'],
      ['Source', 'other', 'Source: Campus survey, 2026'], ['Slide Number', 'body', '2'],
    ]);
    const xml = (await partsOf(out.buffer))['ppt/slides/slide3.xml'];
    expect(XMLValidator.validate(xml)).toBe(true);
    // Starts at the left edge, near the bottom, and stops at the page number.
    expect(xml).toContain('<a:off x="26822" y="6467094"/><a:ext cx="11611900" cy="352501"/>');
    expect(xml).toContain('sz="1200"/><a:t>Source: Campus survey, 2026');
    expect(xml).not.toContain('idx="2"');
  });

  it('refuses a layout where the source would cover something, or could go in two places', async () => {
    const wide = { path: LAYOUT, from: '<a:ext cx="546429"', to: '<a:ext cx="1000000"' };
    const covered = await simpler(wide, { path: LAYOUT, from: '</p:spTree>', to: `${sp(9, '<p:ph type="ftr"/>', '<a:p/>', [4000000, 6467650, 900000, 300000])}</p:spTree>` });
    expect(await editor.listLayouts(covered)).toEqual([]);
    const two = await templateDeck({ replace: [{ path: LAYOUT, from: '</p:spTree>', to: `${sp(9, '<p:ph type="body" idx="9"/>', '<a:p/>', [5000000, 6467650, 3000000, 300000])}</p:spTree>` }] });
    expect(await editor.listLayouts(two)).toEqual([]);
  });

  it('lists a layout with its own source placeholder first, even when a simpler one is used more', async () => {
    const deck = await templateDeck({ replace: [
      { path: 'ppt/slideLayouts/slideLayout1.xml', from: sp(2, '<p:ph type="ctrTitle"/>', '<a:p/>', [4368800, 5486400, 7518400, 1066800]), to: sp(2, '<p:ph type="title"/>', '<a:p/>', [0, 0, 100, 100]) },
      { path: 'ppt/slides/_rels/slide2.xml.rels', from: 'slideLayout2', to: 'slideLayout1' },
    ] });
    expect((await editor.listLayouts(deck)).map((layout) => [layout.layoutId, layout.usedBySlides])).toEqual([['slideLayout2', 0], ['slideLayout1', 2]]);
  });

  it('adds the slide in order, changing only the parts that must change', async () => {
    const deck = await templateDeck();
    const out = await editor.apply(deck, add());
    expect(out).toMatchObject({ slideId: '301', label: 'New slide after slide 1 › “Title & Content” layout' });
    expect(await changedParts(deck, out.buffer)).toEqual([
      '[Content_Types].xml', 'ppt/_rels/presentation.xml.rels', 'ppt/presentation.xml', 'ppt/slides/_rels/slide3.xml.rels', 'ppt/slides/slide3.xml',
    ]);
    const parts = await partsOf(out.buffer);
    for (const [path, xml] of Object.entries(parts)) expect([path, XMLValidator.validate(xml)]).toEqual([path, true]);
    expect(parts['[Content_Types].xml']).toContain('PartName="/ppt/slides/slide3.xml"');
    expect(parts['ppt/slides/_rels/slide3.xml.rels']).toContain('../slideLayouts/slideLayout2.xml');

    const { slides } = await reader.extractDeck(out.buffer);
    expect(slides.map((slide) => slide.sldId)).toEqual(['256', '301', '300']);
    expect(slides[1].creationId).toMatch(/^\d+$/);
    expect(slides[1].shapes.map(({ name, text, hasCreationId }) => [name, text, hasCreationId])).toEqual([
      ['Title', 'Riders want closer chargers', true], ['Finding', 'First\nSecond', true],
      ['Source', 'Source: Campus survey, 2026', true], ['Slide Number', '2', true],
    ]);
  });

  it('takes the title position from the layout and uses the layout’s own source and number boxes', async () => {
    const xml = (await partsOf((await editor.apply(await templateDeck(), add())).buffer))['ppt/slides/slide3.xml'];
    expect(xml).toContain('<p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr/>');
    // Widened to the page number, so a normal source stays on one line.
    expect(xml).toContain('<p:ph type="body" idx="2"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="27273" y="6467650"/><a:ext cx="11611449" cy="352425"/>');
    expect(xml).toContain('<p:ph type="body" idx="3"/>');
    expect(xml).toContain('type="slidenum"');
  });

  it('puts the new slide in the same section as the one before it', async () => {
    const out = await editor.apply(await templateDeck({ sections: true }), add());
    expect((await partsOf(out.buffer))['ppt/presentation.xml']).toContain(
      '<p14:sldIdLst><p14:sldId id="256"/><p14:sldId id="301"/></p14:sldIdLst></p14:section><p14:section name="Rest"');
    expect((await reader.extractDeck(out.buffer)).slides.map((slide) => slide.sldId)).toEqual(['256', '301', '300']);

    const mismatch = await templateDeck({ sections: true, replace: [{ path: 'ppt/presentation.xml', from: '<p14:sldId id="256"/>', to: '' }] });
    expect(await codeOf(editor.apply(mismatch, add()))).toBe('FORMAT_UNSUPPORTED');
  });

  it('never reuses a part name, even one left behind by a deleted slide', async () => {
    const deck = await templateDeck({ parts: { 'ppt/slides/Slide7.xml': '<x/>', 'ppt/slides/_rels/slide9.xml.rels': '<x/>' } });
    expect(Object.keys(await partsOf((await editor.apply(deck, add())).buffer))).toContain('ppt/slides/slide10.xml');
  });

  it('refuses unknown slides and layouts, and layouts that cannot hold a finding', async () => {
    const deck = await templateDeck();
    for (const over of [{ afterSlideId: '999' }, { layoutId: 'slideLayout1' }, { layoutId: '../slides/slide1' }]) {
      expect(await codeOf(editor.apply(deck, add(over)))).toBe('TARGET_NOT_FOUND');
    }
  });

  it('can be revised and commented on afterwards, and later edits keep the comments', async () => {
    const added = await editor.apply(await templateDeck(), add());
    const revised = await editor.apply(added.buffer, revise([{ shapeId: '3', before: 'Second', after: 'Revised' }], added.slideId));
    const deck = await reader.extractDeck(revised.buffer);
    expect(deck.slides[1].shapes[1].text).toBe('First\nRevised');

    const commented = await new PptxCommentWriterService().writeComments(
      revised.buffer, [{ slideIndex: 2, shapeId: '3', severity: 'MINOR', comment: 'Check this' }], deck);
    expect(commented).toMatchObject({ legacy: false, commentCount: 1 });
    const again = await editor.apply(commented.buffer, revise([{ shapeId: '3', before: 'Revised', after: 'Final' }], added.slideId));
    expect(await changedParts(commented.buffer, again.buffer)).toEqual(['ppt/slides/slide3.xml']);
    expect((await partsOf(again.buffer))['ppt/slides/slide3.xml']).toContain('commentRel');
  });
});

describe('PptxEditorService: files it will not edit', () => {
  it.each<[string, TemplateDeckOptions]>([
    ['macros', { parts: { 'ppt/vbaProject.bin': 'x' } }],
    ['a macro-enabled type', { replace: [{ path: '[Content_Types].xml', from: 'presentationml.presentation.main+xml', to: 'macroEnabled.main+xml' }] }],
    ['a digital signature', { parts: { '_xmlsignatures/sig1.xml': '<x/>' } }],
    ['a missing slide', { replace: [{ path: 'ppt/_rels/presentation.xml.rels', from: 'slides/slide2.xml', to: 'slides/missing.xml' }] }],
  ])('refuses a deck with %s', async (_name, options) => {
    expect(await codeOf(editor.apply(await templateDeck(options), revise([{ shapeId: '49', before: 'Sample', after: 'x' }], '256')))).toBe('FORMAT_UNSUPPORTED');
    expect(await codeOf(editor.apply(await templateDeck(options), add()))).toBe('FORMAT_UNSUPPORTED');
  });

  it('gives a plain message, not the parser’s, for a file that is not a deck', async () => {
    await expect(editor.apply(Buffer.from('not a zip'), add())).rejects.toMatchObject({ code: 'FORMAT_UNSUPPORTED', message: expect.not.stringContaining('zip') });
  });
});

describe('PptxEditorService.describeDeck', () => {
  it.each([
    ['text', 'First point', 'Other point'], ['a shape ID', 'id="3"', 'id="33"'],
    ['a position', '<p:spPr></p:spPr>', '<p:spPr><a:xfrm><a:off x="1" y="1"/><a:ext cx="1" cy="1"/></a:xfrm></p:spPr>'],
  ])('notices a change to %s', async (_name, from, to) => {
    const [a, b] = [await templateDeck(), await templateDeck({ replace: [{ path: 'ppt/slides/slide2.xml', from, to }] })];
    expect(await editor.describeDeck(b)).not.toBe(await editor.describeDeck(a));
  });

  it('notices a different layout, but not a repackaged file', async () => {
    const deck = await templateDeck();
    const other = await templateDeck({ replace: [{ path: 'ppt/slides/_rels/slide2.xml.rels', from: 'slideLayout2', to: 'slideLayout1' }] });
    expect(await editor.describeDeck(other)).not.toBe(await editor.describeDeck(deck));
    const repackaged = await templateDeck({ parts: { 'docProps/custom.xml': '<x/>' } });
    expect(repackaged.equals(deck)).toBe(false);
    expect(await editor.describeDeck(repackaged)).toBe(await editor.describeDeck(deck));
  });
});

describe('edit_pptx input', () => {
  const ok = (value: object) => editPptxInput.safeParse(value).success;
  const change = { shapeId: '3', before: 'a', after: 'b' };
  const reviseInput = { ...base, op: 'revise_slide', slideId: '300', changes: [change] };

  it('accepts each operation with its own fields only', () => {
    expect(ok(reviseInput)).toBe(true);
    expect(ok(addInput)).toBe(true);
    expect(ok({ ...reviseInput, title: 'x' })).toBe(false);
    expect(ok({ ...addInput, changes: [change] })).toBe(false);
    expect(ok({ ...addInput, source: undefined })).toBe(false);
    expect(ok({ ...addInput, url: 'https://attacker.test/a.pptx' })).toBe(false);
    expect(ok({ ...addInput, projectId: 'other' })).toBe(false);
  });

  it('ignores a slideId sent with add_slide, which models often add: only afterSlideId sets the position', async () => {
    const out = await editor.apply(await templateDeck(), add({ slideId: '300' }));
    expect(out.label).toContain('after slide 1');
    expect((await reader.extractDeck(out.buffer)).slides.map((slide) => slide.sldId)).toEqual(['256', '301', '300']);
  });

  it('refuses text that is blank, unchanged, too long or cannot be stored on one line', () => {
    for (const after of ['', '  ', 'a', 'two\nlines', 'tab\there', 'null\u0000', 'lone \uD800', 'x'.repeat(1001)]) {
      expect([after, ok({ ...reviseInput, changes: [{ ...change, after }] })]).toEqual([after, false]);
    }
    expect(ok({ ...reviseInput, changes: [{ ...change, after: 'emoji 🚲 is fine' }] })).toBe(true);
    expect(ok({ ...addInput, text: Array(3).fill('x'.repeat(301)) })).toBe(false);
  });

  it('labels the source once', () => {
    expect(sourceLine('Census, 2025')).toBe('Source: Census, 2025');
    expect(sourceLine('Sources: A, B')).toBe('Sources: A, B');
  });
});
