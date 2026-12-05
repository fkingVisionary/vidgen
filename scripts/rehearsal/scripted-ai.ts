import type { PitchCandidate, StoryTone } from '../../packages/core/src/index.ts';
import { EPISODE_PACKAGE_TASK, EPISODE_PITCH_TASK, TOPIC_IDEAS_TASK } from '../../modules/judge/src/index.ts';
import { FakePitchAI, pitchStory, themedPitch } from '../../modules/judge/src/episodes/testing.ts';
import { FakeStudioAI } from '../../modules/judge/src/testing.ts';
import type { AIProvider, ObjectGenerationRequest, ObjectGenerationResult } from '../../packages/providers/src/index.ts';

/**
 * The pilot rehearsal's scripted model (PILOT-DRY). The app's MOCK AI never invents structured content (it answers only
 * the topic ideas, from fixtures), so with it nothing past "Find stories" can run: the pitch job is a MOCK placeholder
 * and the Director holds the episode ("Finding stories ended without any stories"). This model is the e2e test's and
 * the studio tests' scripted fakes, put together, so that the real stages run on scripted answers:
 *
 * - the topic ideas: the MOCK AI's own fixtures (unchanged);
 * - the pitch: the e2e's pilot pitch (the three named stories first, then three of the writer's own), as FakePitchAI;
 * - story mining, the architecture, the script, the storyboard's planning, the Judge, the pronunciation pass and the
 *   single-film Packager: FakeStudioAI (the studio's scripted model; it writes about the Tulip test dossier);
 * - the animation's calls (art direction, cast and set QA, set surfaces, the look judge, the choreographer): the
 *   sample test's scripted answers, generalised (people in every shot, no pops, a sound plan);
 * - the episode writer (the frame's cold open, intro, transitions, conclusion): a writer that reads its prompt and
 *   cites only ESTABLISHED claims, word for word, teasing nothing it may not;
 * - the episode's frame review (QA): no finding;
 * - the episode's Packager: five titles and three thumbnails, each citing an ESTABLISHED claim of its story.
 *
 * Not MOCK (so the real stages are wired), priced at FakeStudioAI's token rates. Nothing leaves the process.
 */

/** The owner's three named stories, as the pitch writer gives them (the e2e's PILOT), with the rest of its pitch. */
const PILOT: Parameters<typeof pitchStory>[0][] = [
  { title: 'The Great Hanoi Rat Hunt', subjectKey: 'Hanoi rat massacre, 1902', subject: 'economics', era: '1902', region: 'French Indochina, Hanoi', tone: 'ABSURD', score: 8.4 },
  { title: 'The Emperor Who Fixed Every Price', subjectKey: "Diocletian's Edict on Maximum Prices, 301", subject: 'economics', era: '301 AD', region: 'Roman Empire', tone: 'SCANDAL', score: 8.2 },
  { title: 'The Clipping Years', subjectKey: 'Kipper- und Wipperzeit, 1619–1623', subject: 'economics', era: '1620s', region: 'Holy Roman Empire', tone: 'ABSURD', score: 8.0 },
];

export function pilotPitch(theme: string) {
  const others: { title: string; subjectKey: string; era: string; region: string; tone: StoryTone }[] = [
    { title: 'The Tulip Crash', subjectKey: 'Tulip mania, 1637', era: '17th century', region: 'Dutch Republic', tone: 'SCANDAL' },
    { title: 'The Mississippi Bubble', subjectKey: 'Mississippi Company collapse, 1720', era: '18th century', region: 'France', tone: 'TRAGEDY' },
    { title: 'The Island of Stone Money', subjectKey: 'Rai stones of Yap', era: '19th century', region: 'Micronesia', tone: 'WONDER' },
  ];
  const candidates: PitchCandidate[] = [...PILOT.map((p, i) => ({ ...pitchStory(p), named: i + 1 })), ...others.map((o) => ({ ...pitchStory({ ...o, subject: 'economics', score: 7.5 }), named: null }))];
  return themedPitch(theme, candidates);
}

const words = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;
const meta = (user: string, out = 1_500) => ({ provider: 'fake-ai', model: 'fake-model', mock: false, usage: [{ unit: 'INPUT_TOKENS' as const, quantity: Math.round(user.length / 4) }, { unit: 'OUTPUT_TOKENS' as const, quantity: out }] });

/** A claim as the episode writer's and the Packager's prompts list it. */
interface ListedClaim {
  key: string;
  verdict: string;
  statement: string;
}

/** Framing lines: no figure, no name, no claim (the frame's FRAMING blocks). */
const FRAMING = [
  'Some true stories sound as if somebody made them up, and I promise you that nobody made up a single one of these.',
  'Stay with me, because every one of these stories ends somewhere you would never guess from where it starts.',
  'Hello, and welcome to Say What, the channel for the stories that sound impossible until you check the record.',
  'Every story today is about money that stopped meaning what everybody thought it meant, and the people who noticed first.',
  'Every one of them is true, and as we like to say around here, that actually happened.',
  'That one still makes me laugh, and it also makes me a little nervous about the coins in my own pocket.',
  'Hold on to that thought, because the next story takes the same idea somewhere even stranger.',
  'So what do these stories have in common? People looked at a rule that could not work, and decided to live with it anyway.',
  'That is all from me for today. Remember that the strangest stories are usually the true ones, because that actually happened.',
];

const DELIVERY = { pace: 'MEDIUM', energy: 'MEDIUM', emotion: 'CURIOUS', pauseBeforeMs: 0, pauseAfterMs: 300, emphasis: [], direction: '' };

export class ScriptedAI extends FakeStudioAI {
  readonly pitch = new FakePitchAI();
  /** Every task asked, in order (the rehearsal reports what ran on scripted answers). */
  readonly asked: string[] = [];
  private cast = 0;

  constructor(private readonly mock: AIProvider) {
    super();
    // A story of about five minutes (the anthology's window for three stories is 15 to 21.5 minutes with the frame).
    this.architectOptions = { secondsPerSequence: 60 };
  }

  override async generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
    this.asked.push(req.task);
    const user = req.messages.map((m) => m.content).join('\n');
    const answer = (object: unknown, out = 1_500): ObjectGenerationResult<T> => ({ object: req.schema.parse(object), meta: meta(user, out) });
    if (req.task === TOPIC_IDEAS_TASK) return this.mock.generateObject(req);
    if (req.task === EPISODE_PITCH_TASK) {
      // The theme is the owner's topic (code keeps the writer's wording only when it carries the topic's words).
      if (!this.pitch.answers.length) this.pitch.queue(pilotPitch('Money that stopped working'));
      return this.pitch.generateObject(req);
    }
    if (req.task === EPISODE_PACKAGE_TASK) return answer(episodePackage(user), 600);
    if (req.task === 'qa.episode.frames') return answer({ findings: [] }, 200);
    if (req.task === 'script.episode' || req.task === 'script.episode.repair') return answer(frameWriter(user), 2_000);
    if (req.task === 'script.episode.factCheck') return answer({ verdict: 'Every fact is a story claim, cited and worded as its verdict allows (rehearsal).', issues: [], edits: [], removals: [], insertions: [] }, 300);
    if (req.task.startsWith('animation.')) return answer(this.animation(req.task, user, req.system ?? ''), 2_000);
    return super.generateObject(req);
  }

  /** The sample test's scripted animation answers (apps/api/src/sample.int.test.ts), with keys of their own per render. */
  private animation(task: string, user: string, system: string): unknown {
    if (task === 'animation.art-direction') {
      const n = ++this.cast;
      const shots = [...user.matchAll(/^- (SH\d+):/gm)].map((m) => m[1]!);
      return {
        period: 'The story’s own time and place',
        characters: [
          { key: `townsman-${n}`, name: 'A townsman', subjectKey: null, basis: 'GENERIC', reuse: false, description: 'a stout man in his forties', costume: 'a plain brown coat, a waistcoat and a flat cap', features: 'a round face and bushy eyebrows', role: 'an ordinary person of the story', genericFigure: null },
          { key: `official-${n}`, name: 'An official', subjectKey: null, basis: 'GENERIC', reuse: false, description: 'a thin woman in her fifties', costume: 'a dark official coat with brass buttons', features: 'a sharp nose and small spectacles', role: 'the authority of the story', genericFigure: null },
        ],
        props: [{ key: `coin-purse-${n}`, name: 'A purse of coins', description: 'a small leather purse full of coins', reuse: false, sizeVsPerson: 0.12 }],
        sets: [{ key: `market-${n}`, name: 'Market square', description: 'a busy market square with stalls', reuse: false, shots: shots.length ? shots : ['SH001'] }],
        notes: [],
      };
    }
    if (task === 'animation.cast-qa') return { singleFigure: true, fullBody: true, plainWhiteBackground: true, matchesStyleAnchor: true, periodAppropriate: true, noText: true, keyoutClean: true, resemblesPresenter: false, rightPlace: true, matchesProportions: true, drawingDefects: [], issues: [] };
    if (task === 'animation.cast-review') return { consistent: true, distinguishable: true, periodAppropriate: true, flagged: [], notes: [] };
    if (task === 'animation.set-surfaces') return { floorY: 0.92, surfaces: [{ label: 'a market stall table', x: 0.7, y: 0.66, width: 0.2 }] };
    if (task === 'animation.look-judge') return { scenes: [...user.matchAll(/^- (SH\d+)/gm)].map((m) => ({ id: m[1]!, styleMatch: 8, legibility: 8, composition: 8, onBrief: 8, physics: 8, issues: [] })) };
    if (task !== 'animation.choreograph') throw new Error(`ScriptedAI: no scripted answer for ${task}`);
    const n = this.cast;
    const sound = system.includes('THE SOUND\n');
    const popsOff = system.includes('NO WORDS ON THE PICTURE: the answer has no pops');
    const shots = [...user.matchAll(/^SHOT (SH\d+)[^\n]*\n([\s\S]*?)(?=^SHOT |(?![\s\S]))/gm)].map((m) => ({ key: m[1]!, words: [...m[2]!.matchAll(/\bw\d+\b/g)].map((w) => w[0]) }));
    return {
      scenes: shots.map((shot, i) => {
        const w = (k: number) => shot.words[Math.min(shot.words.length - 1, k)]!;
        return {
          shotKey: shot.key,
          set: `market-${n}`,
          colour: '#e9d3a8',
          actors: [
            { id: 'a', character: `townsman-${n}`, subjectKey: null, x: 0.36, height: 0.6, flip: false, enter: { at: w(0), from: 'none' }, exit: null, poses: [{ at: w(3), pose: 'point' }], talk: [], hops: [w(2)], sizeGag: false },
            { id: 'b', character: `official-${n}`, subjectKey: null, x: 0.62, height: 0.58, flip: true, enter: { at: w(0), from: 'none' }, exit: null, poses: [], talk: [], hops: [], sizeGag: false },
          ],
          props: [{ id: 'p', prop: `coin-purse-${n}`, height: 0.1, keys: [{ at: w(1), x: 0.5, y: 0.66, rotation: 0 }], arc: 0, landing: 'none', placement: 'held' }],
          ...(popsOff ? {} : { pops: [] }),
          shapes: [],
          camera: i % 3 === 0 ? [{ at: w(0), zoom: 1, x: 0.5, y: 0.5 }, { at: w(5), zoom: 1.08, x: 0.5, y: 0.5 }] : [],
          ...(sound ? { sound: { ambience: 'a busy market square, murmuring crowd', effects: i % 2 === 0 ? [{ what: 'coins clinking in a purse', at: w(1), length: 'short' as const }] : [] } } : {}),
        };
      }),
      newCast: { characters: [], poses: [{ character: `townsman-${n}`, pose: 'point', description: null }], props: [], sets: [] },
    };
  }
}

/** The claims a prompt lists under a heading line, until the next heading: "S1:C001 [ESTABLISHED · HIGH] …". */
function claimsAfter(lines: readonly string[], start: number, re: RegExp): ListedClaim[] {
  const out: ListedClaim[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i]!;
    if (/^(How it|Tease-able|Payoff|Other claims|## |# )/.test(l)) break;
    const m = re.exec(l);
    if (m) out.push({ key: m[1]!, verdict: m[2]!, statement: m[3]!.trim() });
  }
  return out;
}

/**
 * The episode writer, scripted: reads the parts (key and word budget) and each story's tease-able and payoff claims
 * from its prompt; the cold open teases one ESTABLISHED claim of each story, each transition gives the next story's,
 * the conclusion lands each story's ESTABLISHED payoff; framing lines carry no figure. Each part is filled with framing
 * lines to about its aim.
 */
export function frameWriter(prompt: string) {
  const lines = prompt.split('\n');
  const parts = [...prompt.matchAll(/^(?:WRITE |keep  )?\d+\. (COLD_OPEN|INTRO|T\d+|CONCLUSION) — [^:]*: (\d+)–(\d+) words, aim for about (\d+)/gm)].map((m) => ({ key: m[1]!, min: Number(m[2]), max: Number(m[3]), aim: Number(m[4]) }));
  const stories: { key: string; tease: ListedClaim[]; payoff: ListedClaim[] }[] = [];
  lines.forEach((l, i) => {
    const h = /^## (S\d+) — /.exec(l);
    if (h) stories.push({ key: h[1]!, tease: [], payoff: [] });
    const s = stories.at(-1);
    if (!s) return;
    const re = /^(S\d+:C\d+) \[([A-Z_]+) · [A-Z]+\] (.+)$/;
    if (l.startsWith('Tease-able claims')) s.tease = claimsAfter(lines, i, re);
    if (l.startsWith('Payoff claims')) s.payoff = claimsAfter(lines, i, re);
  });
  const established = (cs: ListedClaim[]) => cs.filter((c) => c.verdict === 'ESTABLISHED');
  const block = (text: string, claimKeys: string[] = [], infoClass = claimKeys.length ? 'DOCUMENTED' : 'FRAMING', expression = 'neutral', pose = 'presenting') => ({ text, infoClass, claimKeys, delivery: DELIVERY, presenter: { expression, pose }, visualIntent: '' });
  let f = 0;
  const fill = (blocks: ReturnType<typeof block>[], aim: number, max: number) => {
    const count = () => blocks.reduce((n, b) => n + words(b.text), 0);
    while (count() < aim) {
      const next = FRAMING[f++ % FRAMING.length]!;
      if (count() + words(next) > max) break;
      blocks.splice(Math.max(0, blocks.length - 1), 0, block(next, [], 'FRAMING', 'thinking', 'front'));
    }
    return blocks;
  };
  const out = parts.map((p) => {
    if (p.key === 'COLD_OPEN') {
      const teases = stories.flatMap((s) => established(s.tease).slice(0, 1)).map((c) => block(c.statement, [c.key], 'DOCUMENTED', 'thinking', 'investigating'));
      return { key: p.key, blocks: fill([block(FRAMING[0]!, [], 'FRAMING', 'thinking', 'reading_question'), ...teases, block(FRAMING[1]!, [], 'FRAMING', 'excited', 'presenting')], p.aim, p.max) };
    }
    if (p.key === 'INTRO') return { key: p.key, blocks: fill([block(FRAMING[2]!, [], 'FRAMING', 'excited', 'presenting'), block(FRAMING[3]!), block(FRAMING[4]!, [], 'FRAMING', 'excited', 'shrug_laugh')], p.aim, p.max) };
    if (p.key === 'CONCLUSION') {
      const landings = stories.flatMap((s) => established(s.payoff).slice(0, 1)).map((c) => block(c.statement, [c.key], 'DOCUMENTED', 'shocked', 'shocked'));
      return { key: p.key, blocks: fill([block(FRAMING[7]!, [], 'FRAMING', 'thinking', 'front'), ...landings, block(FRAMING[8]!, [], 'FRAMING', 'excited', 'presenting')], p.aim, p.max) };
    }
    const n = Number(p.key.slice(1));
    const next = stories[n];
    const hook = next ? established(next.tease).slice(1, 2).concat(established(next.tease).slice(0, 1)).slice(0, 1) : [];
    return { key: p.key, blocks: fill([block(FRAMING[5]!, [], 'FRAMING', 'thinking', 'front'), ...hook.map((c) => block(c.statement, [c.key], 'DOCUMENTED', 'investigating', 'presenting'))], p.aim, p.max) };
  });
  return { parts: out };
}

/** The episode Packager, scripted: titles and thumbnails from each story's ESTABLISHED claims, as its prompt lists them. */
export function episodePackage(prompt: string) {
  const stories: { key: string; title: string; claims: ListedClaim[] }[] = [];
  for (const l of prompt.split('\n')) {
    const s = /^- (S\d+): (.+)$/.exec(l);
    if (s) stories.push({ key: s[1]!, title: s[2]!, claims: [] });
    const c = /^ {2}- (C\d+) \[([A-Z_]+)(?: · PAYOFF)?\] (.+)$/.exec(l);
    if (c && stories.length) stories.at(-1)!.claims.push({ key: c[1]!, verdict: c[2]!, statement: c[3]! });
  }
  const firm = stories.map((s) => ({ ...s, claims: s.claims.filter((c) => c.verdict === 'ESTABLISHED' && !/\d/.test(c.statement)) }));
  const titleOf = (c: ListedClaim) => {
    const t = c.statement.replace(/\.$/, '').split(/\s+/).slice(0, 11).join(' ');
    return t.charAt(0).toUpperCase() + t.slice(1);
  };
  const titles = firm.flatMap((s) => s.claims.slice(0, 2).map((c) => ({ text: titleOf(c), claimKeys: [`${s.key}:${c.key}`] }))).slice(0, 5);
  const layouts = ['subject-dominant', 'character-side', 'mascot-reaction'] as const;
  const thumbnails = firm
    .filter((s) => s.claims.length)
    .slice(0, 3)
    .map((s, i) => ({ layout: layouts[i]!, text: s.title.toUpperCase().replace(/[^A-Z ]/g, '').split(/\s+/).filter(Boolean).slice(-3).join(' ') || 'SAY WHAT', claimKeys: [`${s.key}:${s.claims[0]!.key}`], story: s.key, mascotPose: i === 0 ? null : i === 1 ? 'presenting' : 'shocked' }));
  return {
    titles,
    lead: 'Three times money stopped meaning what everyone thought it meant, and the people who noticed first (rehearsal).',
    summary: 'A bounty, an edict and a clipped coin: three true stories of money that stopped working (rehearsal).',
    thumbnails,
    tags: ['money', 'strange history', 'say what'],
    notes: ['Scripted package for the pilot rehearsal.'],
  };
}
