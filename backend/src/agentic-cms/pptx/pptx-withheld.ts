import type { DeckContent } from './pptx.types';

/** Group 1's rule: these slides never reach the model, an approval card or a write. */
const WITHHELD_MARKERS = ['[HIDDEN]', '[CONFIDENTIAL]', '[PROPRIETARY]'];

export function hasWithheldMarker(text: string): boolean {
  const upper = text.toUpperCase();
  return WITHHELD_MARKERS.some((marker) => upper.includes(marker));
}

/**
 * Hidden when the XML show attribute hides it, when any shape text (incl. table cells) contains a
 * marker, or when the speaker notes do.
 */
export function slideIsWithheld(slide: DeckContent['slides'][number]): boolean {
  const shapeTexts = slide.shapes.filter((shape) => shape.text).map((shape) => shape.text);
  return slide.hidden ||
    hasWithheldMarker(slide.speakerNotes ?? '') ||
    shapeTexts.some((text) => hasWithheldMarker(text));
}
