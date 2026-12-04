import type { DeckContent } from './pptx.types';

const WITHHELD_MARKERS = ['[HIDDEN]', '[CONFIDENTIAL]', '[PROPRIETARY]'];

export function hasWithheldMarker(text: string): boolean {
  const upper = text.toUpperCase();
  return WITHHELD_MARKERS.some((marker) => upper.includes(marker));
}

// A title that STARTS with a confidentiality label (e.g. "CONFIDENTIAL - Q3", "Proprietary: ...",
// "[INTERNAL ONLY] roadmap") marks the whole slide as withheld even without bracketed markers.
// Only the slide title (or, lacking one, the first body/other shape with text) is consulted, so a
// footer that merely mentions "Confidential" does not hide the slide.
const TITLE_MARKER_PATTERN = /^[\s[]*(?:CONFIDENTIAL|PROPRIETARY|INTERNAL\s+ONLY)\s*(?:$|[–—:;,.|\]-])/i;

function titleText(slide: DeckContent['slides'][number]): string | undefined {
  const shapes = slide.shapes;
  const title = shapes.find((shape) => shape.type === 'title' && !!shape.text && shape.text.trim().length > 0);
  if (title) return title.text;
  const first = shapes.find((shape) => (shape.type === 'body' || shape.type === 'other') && shape.text && shape.text.trim().length > 0);
  return first?.text;
}

export function titleIsWithheld(slide: DeckContent['slides'][number]): boolean {
  const text = titleText(slide);
  if (!text) return false;
  const lines = text.split('\n').map((line) => line.trim()).filter((line) => line.length > 0);
  if (!lines.length) return false;
  if (TITLE_MARKER_PATTERN.test(lines[0])) return true;
  if (lines.length > 1 && TITLE_MARKER_PATTERN.test(`${lines[0]} ${lines[1]}`)) return true;
  return false;
}

export function slideIsWithheld(slide: DeckContent['slides'][number]): boolean {
  // Hidden when the XML show attribute hides it, when any shape text (incl. table cells) contains a
  // marker, when the speaker notes do, or when the title starts with a confidentiality label.
  const shapeTexts = slide.shapes.filter((shape) => shape.text).map((shape) => shape.text);
  return slide.hidden ||
    hasWithheldMarker(slide.speakerNotes ?? '') ||
    shapeTexts.some((text) => hasWithheldMarker(text)) ||
    titleIsWithheld(slide);
}
