import { CreateChannelInput, DEFAULT_CAPTION_STYLE, DEFAULT_PACING_RULES } from '@docengine/core';

export interface StudioBrief {
  name: string;
  slug: string;
  subject: string;
  audience: string;
  colour: string;
}

export function channelHandle(name: string): string {
  return name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 80).replace(/^-|-$/g, '');
}

/**
 * A new installation has no presenter, voice, library or uploaded references.
 * Pick a single film that can run without any of the owner's branded assets.
 * Validate against the same strict contract the creation endpoint enforces.
 */
export function studioStarter(brief: StudioBrief) {
  const subject = brief.subject.trim();
  if (!subject || !brief.audience.trim() || !brief.name.trim()) throw new Error('Add a channel name, subject and audience.');
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(brief.slug) || brief.slug.length > 80 || /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(brief.slug)) {
    throw new Error('Choose a short handle with lowercase letters, numbers and single hyphens.');
  }
  return CreateChannelInput.parse({
    name: brief.name,
    slug: brief.slug,
    niche: subject,
    guide: {
      visualStyle: {
        name: 'Flat illustration',
        promptFragment: 'Clean two-dimensional editorial illustrations, simple shapes, crisp outlines and flat colours. Keep the main action easy to read.',
        bannedLooks: ['photoreal', '3D render', 'painted textures'],
      },
      captionStyle: DEFAULT_CAPTION_STYLE,
      pacing: DEFAULT_PACING_RULES,
      musicTone: { allowedTones: ['curious', 'serious', 'wonder'], bannedTones: [], wallToWall: false },
      rules: [],
      scriptStyle: 'DOCUMENTARY',
      profile: {
        identity: { descriptor: brief.name, audience: brief.audience, presenter: null },
        editorial: {
          defaultFormat: 'SINGLE_FILM',
          formats: [{ key: 'SINGLE_FILM', label: 'Illustrated documentary', totalMinutes: { min: 8, max: 15 }, stories: null, parts: [{ part: 'STORY', seconds: null }] }],
          researchLens: 'general',
          researchFocusAreas: ['The central question and the people involved', 'The strongest available sources and their limitations', 'What changed and why it matters to the audience'],
          commissioning: {
            strongAt: null,
            reviewAt: null,
            criteria: [
              { key: 'interest', label: 'Interest', weight: 0.3, guidance: 'Why would this audience watch to the end?' },
              { key: 'evidence', label: 'Evidence', weight: 0.3, guidance: 'Which reliable sources establish the central claims?' },
              { key: 'fit', label: 'Channel fit', weight: 0.25, guidance: 'Does this answer a question about the channel’s subject?' },
              { key: 'novelty', label: 'Novelty', weight: 0.15, guidance: 'What does the story add to earlier films?' },
            ],
          },
        },
        narrative: { framing: 'illustrated documentary', fictionDevices: 'forbidden' },
        visual: { medium: 'flat illustration', lighting: 'flat-even', shading: 'none', presence: 'none', periodCostume: false },
        voice: { requireExplicit: true },
        brand: { colors: [{ token: 'primary', hex: brief.colour }, { token: 'paper', hex: '#FFFFFF' }, { token: 'ink', hex: '#111827' }] },
        thumbnail: { layouts: ['character-side'], background: brief.colour, textFill: '#FFFFFF', textStroke: '#111827', fontFamily: 'DejaVu Sans, sans-serif', mascot: 'none' },
        publishing: { categoryId: '27', defaultPrivacy: 'private', disclosureLine: 'This documentary uses AI-assisted illustration and animation.' },
      },
    },
  });
}
