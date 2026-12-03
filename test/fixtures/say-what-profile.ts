import type { ChannelProfileInput } from '../../packages/core/src/contracts/channel-profile.ts';

/**
 * The Say What? channel profile as docs/channels/SAY_WHAT.md (v1) decides it,
 * written out in full: the test that it parses is the proof that the profile
 * can express the channel (the anthology with its part lengths, the six
 * commissioning criteria with their thresholds and hard failures, the voice
 * that must be chosen, the illustrated look, the presenter, the brand tokens
 * and fonts, the thumbnail principles). Stage 3 configures the real channel
 * from the bible; this is a test fixture, not that configuration.
 */
export const SAY_WHAT_PROFILE_V1: ChannelProfileInput = {
  identity: {
    descriptor: 'illustrated documentary entertainment channel of extraordinary true stories',
    tagline: 'That Actually Happened.',
    promise: 'Extraordinary stories and unexpected truths.',
    audience: 'English-speaking general audience, roughly 18–44, who watch long-form documentary entertainment; curious non-specialists who want to come away having learned something genuinely surprising.',
    language: 'en',
    personality: ['conversational', 'intelligent', 'curious', 'entertaining', 'clear', 'dramatically structured', 'occasionally cheeky', 'evidence-led'],
    presenter: {
      castKey: 'say-what-presenter',
      name: 'The Say What? presenter',
      aliases: ['the Say What? mascot', 'retro television presenter'],
      look: 'a retro television set for a head: yellow casing, white screen with black facial features, red mouth and accents, two short antennae with round tips, side speaker vents, strong black outlines; a yellow hoodie with a red question mark, a dark backpack, white gloves, light chunky shoes',
    },
  },
  editorial: {
    subjects: ['history', 'science', 'business and economics', 'mysteries', 'strange human stories', 'geography', 'discoveries', 'disasters', 'extraordinary true events'],
    formats: [
      {
        key: 'ANTHOLOGY',
        label: 'Five-story anthology',
        totalMinutes: { min: 25, max: 36 },
        stories: { min: 5, max: 6, minutesEach: { min: 4, max: 7 } },
        parts: [
          { part: 'COLD_OPEN', seconds: { min: 30, max: 60 } },
          { part: 'INTRO', seconds: { min: 20, max: 40 } },
          { part: 'STORY', seconds: null },
          { part: 'TRANSITION', seconds: { min: 5, max: 15 } },
          { part: 'CONCLUSION', seconds: { min: 45, max: 90 } },
        ],
      },
    ],
    defaultFormat: 'ANTHOLOGY',
    commissioning: {
      criteria: [
        { key: 'curiosity', label: 'Curiosity and clickability', weight: 0.2, guidance: 'would a curious viewer click this story and need to know how it ends?' },
        { key: 'narrative-depth', label: 'Narrative depth', weight: 0.2, guidance: 'does it have a beginning, development, escalation and a payoff?' },
        { key: 'evidence', label: 'Evidence quality', weight: 0.2, guidance: 'can every central claim be supported from good sources?' },
        { key: 'visual-potential', label: 'Visual potential', weight: 0.15, guidance: 'can it be told in strong illustrated scenes?' },
        { key: 'originality', label: 'Originality', weight: 0.15, guidance: "is it fresh against the channel's stories and the obvious takes?" },
        { key: 'runtime', label: 'Runtime viability', weight: 0.1, guidance: 'does it sustain four honest minutes without padding?' },
      ],
      strongAt: 8.5,
      reviewAt: 7.5,
      hardFailures: [
        'The central claims cannot be supported',
        'The evidence is insufficient',
        'The runtime would need padding',
        'The title would need exaggeration',
        'It duplicates existing work without a meaningful new angle',
        'Rights or policy issues cannot be resolved',
      ],
    },
    researchFocusAreas: [
      'What actually happened, separated from later retellings',
      'The people involved and what they wanted',
      'The turning point: the "say what?" moment and what explains it',
      'What the records show, what experts argue, and what nobody knows',
      'Where each famous detail comes from and how reliable it is',
    ],
    researchLens: 'general',
  },
  narrative: { framing: 'illustrated true-story documentary', fictionDevices: 'forbidden' },
  voice: { requireExplicit: true, delivery: 'Warm, curious, confident and conversational; a lift on reveals; measured and respectful on tragedies.' },
  visual: {
    medium: 'fully illustrated graphic-novel documentary',
    framing: 'illustrated true-story documentary',
    lighting: 'dramatic',
    shading: 'cel',
    presence: 'presenter-only',
    periodCostume: true,
    visualProfileFamilyId: null,
    render: {
      name: 'Say What?',
      palette: { background: '#0B0B0E', surface: '#1a1a20', paper: '#FFFFFF', ink: '#0B0B0E', text: '#FFFFFF', muted: '#b8b8c0', accent: '#FFD700', highlight: '#E53935' },
      fonts: { display: '"Bebas Neue", sans-serif', body: 'Montserrat, sans-serif', caption: 'Montserrat, sans-serif' },
      grain: 0.1,
      vignette: 0.2,
    },
  },
  brand: {
    colors: [
      { token: 'primary-yellow', hex: '#FFD700' },
      { token: 'white', hex: '#FFFFFF' },
      { token: 'near-black', hex: '#0B0B0E' },
      { token: 'accent-red', hex: '#E53935' },
    ],
    fonts: [
      { role: 'titles', family: 'Bebas Neue', weights: [400], licence: 'SIL OFL 1.1', assetKey: 'bebas-neue' },
      { role: 'headlines', family: 'Montserrat', weights: [800], licence: 'SIL OFL 1.1' },
      { role: 'support', family: 'Montserrat', weights: [400, 500], licence: 'SIL OFL 1.1' },
    ],
    assets: [
      { role: 'mascot-master', key: 'mascot-master', licence: 'Owned by the channel', source: 'The canonical vector master of the brand pack (white screen)' },
      { role: 'font', key: 'bebas-neue', licence: 'SIL OFL 1.1', source: 'The font file of the brand pack' },
    ],
  },
  thumbnail: {
    layouts: ['subject-dominant', 'mascot-reaction', 'character-side'],
    background: '#0B0B0E',
    textFill: '#FFD700',
    textStroke: '#0B0B0E',
    accent: '#E53935',
    fontFamily: '"Bebas Neue", sans-serif',
    maxWords: 4,
    mascot: 'optional',
  },
  production: { videoCapUsd: null, animationCapUsd: null, imageModel: null, lookThreshold: null },
  publishing: { categoryId: '27', defaultPrivacy: 'private', madeForKids: false, disclosureLine: 'Illustrated and animated with AI-assisted tools; every story is researched from the sources above.', honestTitles: true },
};
