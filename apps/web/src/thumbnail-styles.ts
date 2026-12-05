/** Each thumbnail layout by the name Gate 2 and the Sample page show it under (THUMB-1: the two styles of SW-035). */
const STYLE_NAMES: Record<string, string> = {
  'character-side': 'Character to the side',
  'subject-dominant': 'Subject dominant',
  'mascot-reaction': 'Mascot reaction',
  'banner-scene': 'Banner over the scene',
  'big-reaction': 'Big reaction',
};

/** A layout's style name (the layout's own key for one this page does not know). */
export const thumbnailStyleName = (layout: string): string => STYLE_NAMES[layout] ?? layout;
