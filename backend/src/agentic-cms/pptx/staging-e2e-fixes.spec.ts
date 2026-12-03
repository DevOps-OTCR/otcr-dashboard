import { titleIsWithheld, slideIsWithheld } from '../tools/pptx-review.tools';
import { PptxReaderService } from './pptx-reader.service';
import { SlideSubmissionsService } from '../../slide-submissions/slide-submissions.service';
import type { DeckContent, SlideContent, ShapeInfo } from './pptx.types';

type Slide = DeckContent['slides'][number];

function makeShape(spId: number, name: string, type: ShapeInfo['type'], text: string): ShapeInfo {
  return { spId: String(spId), name, type, hasCreationId: false, text };
}

function makeSlide(over: Partial<Slide> = {}): Slide {
  return {
    index: 1,
    sldId: '256',
    slideFile: 'slides/slide1.xml',
    hidden: false,
    title: '',
    bodyText: [],
    speakerNotes: '',
    shapes: [],
    ...over,
  } as Slide;
}

const CHART_XML = `<?xml version='1.0' encoding='UTF-8' standalone='yes'?>
<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><c:date1904 val="0"/><c:chart><c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US"/><a:t>NPV by option</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title><c:autoTitleDeleted val="0"/><c:plotArea><c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:ser><c:idx val="0"/><c:order val="0"/><c:tx><c:strRef><c:f>Sheet1!$B$1</c:f><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>NPV (10 yr, $M)</c:v></c:pt></c:strCache></c:strRef></c:tx><c:cat><c:strRef><c:f>Sheet1!$A$2:$A$4</c:f><c:strCache><c:ptCount val="3"/><c:pt idx="0"><c:v>Option A: Leased</c:v></c:pt><c:pt idx="1"><c:v>Option B: Dryer + Bins</c:v></c:pt><c:pt idx="2"><c:v>Option C: Full Build</c:v></c:pt></c:strCache></c:strRef></c:cat><c:val><c:numRef><c:f>Sheet1!$B$2:$B$4</c:f><c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="3"/><c:pt idx="0"><c:v>0.4</c:v></c:pt><c:pt idx="1"><c:v>2.9</c:v></c:pt><c:pt idx="2"><c:v>1.6</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser><c:dLbls><c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="1200"><a:solidFill><a:srgbClr val="1A1A1A"/></a:solidFill></a:defRPr></a:pPr></a:p></c:txPr><c:showLegendKey val="0"/><c:showVal val="1"/><c:showCatName val="0"/><c:showSerName val="0"/><c:showPercent val="0"/><c:showBubbleSize val="0"/><c:showLeaderLines val="1"/></c:dLbls><c:gapWidth val="80"/><c:axId val="-2068027336"/><c:axId val="-2113994440"/></c:barChart><c:catAx><c:axId val="-2068027336"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="b"/><c:majorTickMark val="out"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/><c:crossAx val="-2113994440"/><c:crosses val="autoZero"/><c:auto val="1"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/><c:noMultiLvlLbl val="0"/></c:catAx><c:valAx><c:axId val="-2113994440"/><c:scaling/><c:delete val="0"/><c:axPos val="l"/><c:majorGridlines/><c:majorTickMark val="out"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/><c:crossAx val="-2068027336"/><c:crosses val="autoZero"/></c:valAx></c:plotArea><c:legend><c:legendPos val="b"/><c:overlay val="0"/></c:legend><c:dispBlanksAs val="gap"/></c:chart><c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="1800"/></a:pPr><a:endParaRPr lang="en-US"/></a:p></c:txPr><c:externalData r:id="rId1"><c:autoUpdate val="0"/></c:externalData></c:chartSpace>`;

import * as JSZip from 'jszip';

async function buildChartPptx(chartXml: string = CHART_XML): Promise<Buffer> {
  const zip = new JSZip();

  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
  <Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>
  <Override PartName="/ppt/charts/chart1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>
</Types>`,
  );

  zip.file(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
</Relationships>`,
  );

  zip.file(
    'ppt/presentation.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
                xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:sldIdLst>
    <p:sldId id="256" r:id="rId2"/>
  </p:sldIdLst>
</p:presentation>`,
  );

  zip.file(
    'ppt/_rels/presentation.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
</Relationships>`,
  );

  zip.file(
    'ppt/slides/slide1.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
       xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
       xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:cSld>
    <p:spTree>
      <p:graphicFrame>
        <p:nvGraphicFramePr>
          <p:cNvPr id="3" name="Chart 1"/>
          <p:cNvGraphicFramePr/>
          <p:nvPr/>
        </p:nvGraphicFramePr>
        <p:xfrm><a:off x="0" y="0"/><a:ext cx="9144000" cy="5143500"/></p:xfrm>
        <a:graphic>
          <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart">
            <c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rId5"/>
          </a:graphicData>
        </a:graphic>
      </p:graphicFrame>
    </p:spTree>
  </p:cSld>
</p:sld>`,
  );

  zip.file(
    'ppt/slides/_rels/slide1.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart1.xml"/>
</Relationships>`,
  );

  zip.file('ppt/charts/chart1.xml', chartXml);

  return zip.generateAsync({ type: 'nodebuffer' });
}

describe('slide / title withholding filters', () => {
  it('withholds a slide whose first other/body text shape is confidential', () => {
    const slide = makeSlide({
      index: 2,
      sldId: '257',
      shapes: [makeShape(2, 'Body', 'other', 'CONFIDENTIAL - internal pricing notes')],
      bodyText: ['CONFIDENTIAL - internal pricing notes'],
    });
    expect(slideIsWithheld(slide)).toBe(true);
  });

  it('withholds a title type shape with proprietary title', () => {
    const titleSlide = makeSlide({
      title: 'Proprietary: roadmap',
      shapes: [makeShape(2, 'Title', 'title', 'Proprietary: roadmap')],
    });
    expect(titleIsWithheld(titleSlide)).toBe(true);
    expect(slideIsWithheld(titleSlide)).toBe(true);
  });

  it('withholds an [INTERNAL ONLY] plan title', () => {
    const internalOnlySlide: SlideContent = makeSlide({
      title: '[INTERNAL ONLY] plan',
      shapes: [makeShape(2, 'Title', 'title', '[INTERNAL ONLY] plan')],
    });
    expect(titleIsWithheld(internalOnlySlide)).toBe(true);
    const slide = makeSlide({
      title: '[INTERNAL ONLY] plan',
      shapes: [makeShape(2, 'Title', 'title', '[INTERNAL ONLY] plan')],
    });
    expect(slideIsWithheld(slide)).toBe(true);
  });

  it('does NOT withhold a normal title with a separate Confidential footer shape', () => {
    const normalTitleSlide: SlideContent = makeSlide({
      title: 'Market context',
      shapes: [makeShape(2, 'Title', 'title', 'Market context')],
    });
    const slide = makeSlide({
      title: 'Market context',
      shapes: [
        makeShape(2, 'Title', 'title', 'Market context'),
        makeShape(10, 'Footer', 'other', 'Confidential'),
      ],
      bodyText: [],
    });
    expect(titleIsWithheld(normalTitleSlide)).toBe(false);
    expect(slideIsWithheld(slide)).toBe(false);
  });

  it('does NOT withhold "Proprietary software market overview" title', () => {
    const slide = makeSlide({
      title: 'Proprietary software market overview',
      shapes: [makeShape(2, 'Title', 'title', 'Proprietary software market overview')],
    });
    expect(titleIsWithheld(slide)).toBe(false);
    expect(slideIsWithheld(slide)).toBe(false);
  });

  it('does NOT withhold "Confidential findings" title', () => {
    const slide = makeSlide({
      title: 'Confidential findings',
      shapes: [makeShape(2, 'Title', 'title', 'Confidential findings')],
    });
    expect(titleIsWithheld(slide)).toBe(false);
    expect(slideIsWithheld(slide)).toBe(false);
  });

  it('withholds a title with CONFIDENTIAL followed by an en dash', () => {
    const slide = makeSlide({
      title: 'CONFIDENTIAL – pricing',
      shapes: [makeShape(2, 'Title', 'title', 'CONFIDENTIAL – pricing')],
    });
    expect(titleIsWithheld(slide)).toBe(true);
    expect(slideIsWithheld(slide)).toBe(true);
  });

  it('withholds a slide whose other shape starts with CONFIDENTIAL even when title shape is empty', () => {
    const slide = makeSlide({
      title: '',
      shapes: [
        makeShape(2, 'Title', 'title', ''),
        makeShape(3, 'Body', 'other', 'CONFIDENTIAL - notes'),
      ],
      bodyText: ['CONFIDENTIAL - notes'],
    });
    expect(slideIsWithheld(slide)).toBe(true);
  });

  it('withholds a title type shape whose text is CONFIDENTIAL followed by Pricing notes on a new line', () => {
    const slide = makeSlide({
      title: 'CONFIDENTIAL\nPricing notes',
      shapes: [makeShape(2, 'Title', 'title', 'CONFIDENTIAL\nPricing notes')],
    });
    expect(titleIsWithheld(slide)).toBe(true);
    expect(slideIsWithheld(slide)).toBe(true);
  });

  it('withholds a title with INTERNAL ONLY split over lines', () => {
    const slide = makeSlide({
      title: 'INTERNAL\nONLY\nRoadmap',
      shapes: [makeShape(2, 'Title', 'title', 'INTERNAL\nONLY\nRoadmap')],
    });
    expect(titleIsWithheld(slide)).toBe(true);
  });

  it('does NOT withhold a title that merely starts with Confidentiality', () => {
    const confidentialitySlide: SlideContent = makeSlide({
      title: 'Confidentiality agreement overview',
      shapes: [makeShape(2, 'Title', 'title', 'Confidentiality agreement overview')],
    });
    const slide = makeSlide({
      title: 'Confidentiality agreement overview',
      shapes: [makeShape(2, 'Title', 'title', 'Confidentiality agreement overview')],
    });
    expect(titleIsWithheld(confidentialitySlide)).toBe(false);
    expect(slideIsWithheld(slide)).toBe(false);
  });
});

describe('PptxReaderService chart text extraction', () => {
  it('fills the chart shape text with categories, series values, and axis titles', async () => {
    const buffer = await buildChartPptx();
    const service = new PptxReaderService();
    const deck = await service.extractDeck(buffer);

    expect(deck.slides).toHaveLength(1);
    const shapes = deck.slides[0].shapes as Array<{ text?: string }>;
    const chart = shapes.find((s) => typeof s.text === 'string' && s.text.includes('Categories:'));
    expect(chart).toBeDefined();
    const text = chart!.text as string;
    expect(text).toContain('Categories: Option A: Leased, Option B: Dryer + Bins, Option C: Full Build');
    expect(text).toContain('Series NPV (10 yr, $M): 0.4, 2.9, 1.6');
    expect(text).toContain('Axis titles: none');
    expect(text).toContain('Chart: NPV by option');
  });

  async function chartText(chartXml: string): Promise<string> {
    const buffer = await buildChartPptx(chartXml);
    const service = new PptxReaderService();
    const deck = await service.extractDeck(buffer);
    const shapes = deck.slides[0].shapes as Array<{ text?: string }>;
    const chart = shapes.find((s) => typeof s.text === 'string' && s.text.includes('Series'));
    expect(chart).toBeDefined();
    return chart!.text as string;
  }

  function chartWithSeries(opts: { name: string; valPts: string; catPts?: string }): string {
    const cat = opts.catPts
      ? `<c:cat><c:strRef><c:f>Sheet1!$A$2:$A$2</c:f><c:strCache>${opts.catPts}</c:strCache></c:strRef></c:cat>`
      : '';
    return `<?xml version='1.0' encoding='UTF-8' standalone='yes'?>
<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><c:chart><c:plotArea><c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:ser><c:idx val="0"/><c:order val="0"/><c:tx><c:v>${opts.name}</c:v></c:tx>${cat}<c:val><c:numRef><c:f>Sheet1!$B$2:$B$2</c:f><c:numCache><c:formatCode>General</c:formatCode>${opts.valPts}</c:numCache></c:numRef></c:val></c:ser><c:axId val="1"/><c:axId val="2"/></c:barChart></c:plotArea></c:chart></c:chartSpace>`;
  }

  it('summarizes a single-point series without throwing', async () => {
    const xml = chartWithSeries({
      name: 'Solo',
      valPts: '<c:ptCount val="1"/><c:pt idx="0"><c:v>7</c:v></c:pt>',
      catPts: '<c:ptCount val="1"/><c:pt idx="0"><c:v>Only</c:v></c:pt>',
    });
    const text = await chartText(xml);
    expect(text).toContain('Series Solo: 7');
  });

  it('does not hang on an out-of-range pt idx and returns a string', async () => {
    const xml = chartWithSeries({
      name: 'Huge',
      valPts: '<c:ptCount val="1"/><c:pt idx="999999999"><c:v>7</c:v></c:pt>',
    });
    const text = await chartText(xml);
    expect(typeof text).toBe('string');
  });

  it('keeps a sparse series value whose only pt idx is 240 when there are 250 categories', async () => {
    const catPts = Array.from({ length: 250 }, (_, i) => `<c:pt idx="${i}"><c:v>Cat ${i}</c:v></c:pt>`).join('');
    const chartXml = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:barChart><c:ser><c:tx><c:v>Sales</c:v></c:tx><c:cat><c:strRef><c:strCache>${catPts}</c:strCache></c:strRef></c:cat><c:val><c:numRef><c:numCache><c:pt idx="240"><c:v>777</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>`;
    const text = await chartText(chartXml);
    expect(text).toContain('777');
  });

  it('lists pt values in document order when idx is omitted', async () => {
    const xml = chartWithSeries({
      name: 'NoIdx',
      valPts: '<c:ptCount val="3"/><c:pt><c:v>1</c:v></c:pt><c:pt><c:v>2</c:v></c:pt><c:pt><c:v>3</c:v></c:pt>',
    });
    const text = await chartText(xml);
    expect(text).toContain('Series NoIdx: 1, 2, 3');
  });

  it('withholds a chart slide whose last of 250 category labels is confidential, and the chart text contains it', async () => {
    const catPts = Array.from({ length: 250 }, (_, i) => `<c:pt idx="${i}"><c:v>${i === 249 ? '[CONFIDENTIAL] pricing tier' : `Cat ${i}`}</c:v></c:pt>`).join('');
    const chartXml = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:barChart><c:ser><c:tx><c:v>Sales</c:v></c:tx><c:cat><c:strRef><c:strCache>${catPts}</c:strCache></c:strRef></c:cat><c:val><c:numRef><c:numCache><c:pt idx="0"><c:v>1</c:v></c:pt><c:pt idx="249"><c:v>42</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>`;
    const buffer = await buildChartPptx(chartXml);
    const deck = await new PptxReaderService().extractDeck(buffer);
    expect(slideIsWithheld(deck.slides[0])).toBe(true);
    const shapes = deck.slides[0].shapes as Array<{ text?: string }>;
    const chart = shapes.find((s) => typeof s.text === 'string' && s.text.includes('Categories:'));
    expect(chart).toBeDefined();
    expect(chart!.text as string).toContain('[CONFIDENTIAL]');
  });

  it('withholds a chart slide whose category label is a numeric-entity [CONFIDENTIAL] tier', async () => {
    const catPts = '<c:ptCount val="1"/><c:pt idx="0"><c:v>&#91;CONFIDENTIAL&#93; tier</c:v></c:pt>';
    const chartXml = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:barChart><c:ser><c:tx><c:v>Sales</c:v></c:tx><c:cat><c:strRef><c:strCache>${catPts}</c:strCache></c:strRef></c:cat><c:val><c:numRef><c:numCache><c:pt idx="0"><c:v>1</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>`;
    const buffer = await buildChartPptx(chartXml);
    const deck = await new PptxReaderService().extractDeck(buffer);
    expect(slideIsWithheld(deck.slides[0])).toBe(true);
  });

  it('does NOT withhold a chart slide when [HIDDEN] appears only in an XML comment', async () => {
    const chartXml = CHART_XML.replace('<c:chart>', '<!-- [HIDDEN] --><c:chart>');
    const buffer = await buildChartPptx(chartXml);
    const deck = await new PptxReaderService().extractDeck(buffer);
    expect(slideIsWithheld(deck.slides[0])).toBe(false);
  });
});

describe('SlideSubmissionsService.isWordOrPowerPointLink', () => {
  const isLink = (url: string): boolean => {
    const proto = Object.create(SlideSubmissionsService.prototype);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return (proto as any).isWordOrPowerPointLink(new URL(url));
  };

  it('accepts a Google Docs document link', () => {
    expect(isLink('https://docs.google.com/document/d/abc/edit')).toBe(true);
  });

  it('accepts a Google Docs document link with /u/1/ path segment', () => {
    expect(isLink('https://docs.google.com/document/u/1/d/abc/edit')).toBe(true);
  });

  it('accepts a SharePoint :p: link', () => {
    expect(isLink('https://tenant.sharepoint.com/:p:/g/abc123')).toBe(true);
  });

  it('rejects a Google Sheets link', () => {
    expect(isLink('https://docs.google.com/spreadsheets/d/abc')).toBe(false);
  });

  it('rejects an arbitrary non-document file URL', () => {
    expect(isLink('https://example.com/file')).toBe(false);
  });
});
