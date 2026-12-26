import type { PitchCandidate, StoryTone } from '../../packages/core/src/index.ts';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ProviderError } from '../../packages/providers/src/index.ts';
import { COSTUME_DRAW_TASK, COSTUME_JUDGE_TASK, EPISODE_PACKAGE_TASK, EPISODE_PITCH_TASK, TOPIC_IDEAS_ERA_TASK, TOPIC_IDEAS_TASK, judgeTask } from '../../modules/judge/src/index.ts';
import { THUMBNAIL_LAYOUTS } from '../../packages/core/src/index.ts';
import { FakePitchAI, pitchStory, themedPitch } from '../../modules/judge/src/episodes/testing.ts';
import { FakeStudioAI } from '../../modules/judge/src/testing.ts';
import { fakeShot } from '../../modules/storyboard/src/testing.ts';
import type { AIProvider, ObjectGenerationRequest, ObjectGenerationResult } from '../../packages/providers/src/index.ts';
import type { WriterOutput } from '../../modules/script/src/schemas.ts';
import { FIX_READ, holdsWholeFix, pace, RehearsalMemory } from './faults.ts';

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
 * Not MOCK (so the real stages are wired), priced per token in two tiers (KI-985), so that every price a page shows can
 * be held against the ledger. Nothing leaves the process.
 */

/** The small vision model of the picture checks, as a deployment names one (ANIMATION_QA_MODEL). */
export const VISION_MODEL = 'fake-vision';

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
const meta = (user: string, out = 1_500, model = 'fake-model') => ({
  provider: 'fake-ai',
  model,
  mock: false,
  usage: [
    { unit: 'INPUT_TOKENS' as const, quantity: Math.round(user.length / 4) },
    { unit: 'OUTPUT_TOKENS' as const, quantity: out },
  ],
});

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

/** FRAMING[2] in other words, for the rewrite after a fact checker's note: it stands while its words are spoken. */
const WELCOME_AGAIN =
  'Welcome to Say What, the channel for the stories nobody believes until they have checked the record.';

/** The episode's one ask to subscribe: a framing line of its own, at most 16 words. */
const SUBSCRIBE = 'If stories like this one make your day, subscribe, and let us look at the next.';

const DELIVERY = { pace: 'NORMAL', energy: 'MEDIUM', emotion: 'CURIOUS', emphasis: [], pauseBefore: { length: 'NONE', reason: null }, pauseAfter: { length: 'NONE', reason: null } };

/**
 * Story narration to bring a scripted story to its length: the studio's fake writer gives one short block per beat
 * (about 1:20 for the test dossier), under the anthology's 4:00 minimum, so every story was sent back twice and escalated.
 * These sentences carry no figure, no name, no quotation and no one's thoughts: the script's evidence checks have
 * nothing to hold against them. Appended to the story's own blocks, never to a speech or a framing line.
 */
const STORY_PADDING = [
  'Coins changed hands in the market every morning, and every evening the price of bread had moved again.',
  'Nobody in the streets could say any longer what a day of work was really worth.',
  'The rule looked simple on paper, and in the streets it turned into something else entirely.',
  'Shops opened late, closed early, and kept the best of their goods out of sight.',
  'Every new order from above came with a stamp, a seal and a long list of exceptions.',
  'Traders learned quickly that the safest coin was the one spent before supper.',
  'Prices were written in chalk, so that they could be wiped away by the afternoon.',
  'Along the river, the barges waited for days while their owners argued over payment.',
  'Bakers weighed their loaves twice, and customers weighed them a third time at home.',
  'The officials counted what came in, and somehow the count was never quite enough.',
  'A rule meant to fix one problem quietly opened the door to three new ones.',
  'In the taverns, the jokes about the new money spread faster than the money itself.',
  'Every household kept a small hoard of something solid, just in case.',
  'Market days grew louder, longer and a great deal more suspicious.',
  'Ledgers filled up with entries that made sense to nobody outside the counting house.',
  'Inspectors walked the stalls with lists, and the stall keepers walked a step ahead of them.',
  'Goods that were plentiful in spring had vanished from the shelves by summer.',
  'Whole streets switched to trading favours, cloth and grain instead of coin.',
  'The harder the rules pushed, the more cleverly people found ways around them.',
  'What began as an order ended as a game, and everyone in town knew the rules of the game.',
  'Carts arrived at the gates half empty, and left again fully loaded.',
  'Somewhere between the decree and the doorstep, the plan stopped working.',
  'Small coins became so scarce that change was given in eggs and candles.',
  'Every merchant kept two price lists, one for the inspectors and one for friends.',
  'The weight of a coin mattered more than the face stamped on it.',
  'Rumours of the next change arrived long before the change itself.',
  'Even the tax collectors started asking to be paid in kind.',
  'At the harbour, ships waited offshore until the prices turned in their favour.',
  'Clever traders bought early, sold late, and kept their mouths shut in between.',
  'A promise of payment travelled further than any purse of coins.',
  'Every street corner had its own rate of exchange, and none of them agreed.',
  'Workshops slowed, then stopped, then started again under new and stranger terms.',
  'Old coins were melted down, and the new ones never seemed to weigh the same.',
  'The town criers announced new rules so often that crowds stopped gathering to listen.',
  'Each fix from the capital made the next problem a little worse.',
  'Families learned to keep their savings in things that could be eaten, worn or burned.',
  'Prices rose in the morning and rose again before the market closed.',
  'The plan made perfect sense in the palace, and almost none in the market square.',
  'Soon, the most valuable skill in town was knowing which coins to refuse.',
  'Trust, once spent, turned out to be the hardest currency of all to earn back.',
  'Rules piled on top of rules until even the clerks lost track of them.',
  'Gates, bridges and ferries each charged their own fee, in their own preferred money.',
  'Every season brought a new coin, and every coin brought a new complaint.',
  'Shopkeepers started weighing coins on little scales hidden under the counter.',
  'Whole villages went back to barter, as if the money had never existed.',
  'It was not a crisis that arrived in one day, but one that crept in a little every week.',
  'The ordinary business of buying a loaf of bread had become a small negotiation.',
  'Behind every closed shutter, somebody was still trading, only more quietly.',
];

/** About five and a half minutes of narration at the studio's speaking rate (a story under 3:36 is refused). */
const STORY_WORDS = 800;

/**
 * Two names the voice's detector flags (foreign spellings), for the pronunciation pass to be asked about: the first
 * story written says them once, in a reconstruction, so that one story of the pilot has a name the owner decides.
 */
export const NAMED_LINE = 'Traders from Haarlem and Alkmaar argued about it for weeks.';

/** The story's own blocks (no speech, no framing), each section brought to its share of STORY_WORDS; `named`: NAMED_LINE in its first reconstruction. */
export function padStory(out: WriterOutput, task: string, named = false): WriterOutput {
  const all = out.sections.flatMap((x) => x.blocks);
  const total = all.reduce((n, b) => n + words(b.text), 0);
  const want = task === 'script.rewrite' ? STORY_WORDS / 5 : STORY_WORDS / Math.max(1, out.sections.length);
  let k = 0;
  let name = named;
  return {
    ...out,
    sections: out.sections.map((sec) => {
      const blocks = sec.blocks.map((b) => ({ ...b }));
      const reconstruction = name ? blocks.find((b) => !b.speakerId && b.infoClass === 'RECONSTRUCTION') : undefined;
      if (reconstruction) {
        reconstruction.text = `${reconstruction.text} ${NAMED_LINE}`;
        name = false;
      }
      const targets = blocks.filter((b) => !b.speakerId && b.infoClass !== 'FRAMING' && b.infoClass !== 'FICTION');
      if (!targets.length || total >= STORY_WORDS) return { ...sec, blocks };
      let have = blocks.reduce((n, b) => n + words(b.text), 0);
      for (let i = 0; have < want && i < 60; i++) {
        const t = targets[i % targets.length]!;
        const line = STORY_PADDING[k++ % STORY_PADDING.length]!;
        t.text = `${t.text} ${line}`;
        have += words(line);
      }
      return { ...sec, blocks };
    }),
  };
}

/** The beats a shots call is asked for, as its prompt lists them: `- VB01 "title" 1.1:0 → 1.1:end: plan as …`. */
const beatsToPlan = (prompt: string): { key: string; from: string; to: string }[] =>
  [...prompt.matchAll(/^- (VB\d+) ".*?" (\S+) → (\S+): plan as /gm)].map((m) => ({
    key: m[1]!,
    from: m[2]!,
    to: m[3]!,
  }));

export class ScriptedAI extends FakeStudioAI {
  readonly pitch = new FakePitchAI();
  /** Every task asked, in order (the rehearsal reports what ran on scripted answers). */
  readonly asked: string[] = [];
  /** The staging model's price for a call that names no model, a small vision model's for the picture checks. */
  override readonly info: AIProvider['info'] = {
    kind: 'AI',
    name: 'fake-ai',
    mock: false,
    rates: [
      { provider: 'fake-ai', unit: 'INPUT_TOKENS', usdPerUnit: 3e-6 },
      { provider: 'fake-ai', unit: 'OUTPUT_TOKENS', usdPerUnit: 1.5e-5 },
      { provider: 'fake-ai', model: VISION_MODEL, unit: 'INPUT_TOKENS', usdPerUnit: 1e-7 },
      { provider: 'fake-ai', model: VISION_MODEL, unit: 'OUTPUT_TOKENS', usdPerUnit: 5e-7 },
    ],
  };

  /** Shots a render's choreographer was asked about already (render number:shot key): the re-staging call answers them again. */
  private readonly staged = new Set<string>();
  /** What the scripted variants did (the rehearsal's report; also on the server's log). */
  readonly variants: string[] = [];
  private note(what: string): void {
    this.variants.push(what);
    console.warn(JSON.stringify({ rehearsal: 'scripted-variant', at: new Date().toISOString(), what }));
  }

  constructor(
    private readonly mock: AIProvider,
    readonly memory = new RehearsalMemory(),
  ) {
    super();
    // A story of about five and a half minutes: five sequences of 66 s, and its script brought to that length.
    this.architectOptions = { secondsPerSequence: 66 };
    // One shot a beat. The fake itself knows only the beats of its newest answer, and a story of this length is planned
    // a section at a time: every section's beats first, then every section's shots.
    this.shots = (prompt) => ({
      shots: beatsToPlan(prompt)
        .filter((b) => b.key !== 'VB01' || !this.memory.faultStands('board-check'))
        .map((b) => fakeShot(b.key, { from: b.from, to: b.to })),
      beats: [],
    });
    this.factChecker = () => {
      const open = this.memory.fault('script-check');
      if (open) this.note('script: the fact checker leaves one critical note open');
      return factCheckAnswer(open ? '1.2' : null);
    };
    this.writerTransform = (out, task) => {
      // The fake writer's rewrite of a section leaves out that its first block asks the script's question, and the page
      // would have the owner pay for a second rewrite to put that right.
      const asks = task === 'script.rewrite' && !out.centralQuestion.posedIn && out.sections[0]?.sequence === 1;
      if (asks) out = { ...out, centralQuestion: { ...out.centralQuestion, posedIn: '1.1' } };
      const named = task !== 'script.rewrite' && this.memory.next('stories written') === 1;
      if (named) this.note(`script: the first story written says "${NAMED_LINE}" (two names for the pronunciation pass)`);
      return padStory(out, task, named);
    };
    // The pilot's one uncertain name: the first name the pronunciation pass is asked about is left for the owner (60%).
    this.pronunciations = this.memory.count('names asked') ? [] : [
      (names: string[]) => {
        this.memory.next('names asked');
        this.note(`pronunciation: "${names[0]}" answered at 0.6 (left for the owner); ${names.length - 1} other name(s) at 0.95`);
        return { terms: names.map((term, i) => ({ term, method: 'DEFAULT' as const, confidence: i === 0 ? 0.6 : 0.95, note: i === 0 ? 'Not sure how the narrator should say it (rehearsal).' : 'An ordinary name of the language (rehearsal).' })) };
      },
    ];
  }

  override async generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
    const r = await this.answerOf(req);
    // A render asks dozens of times and is long enough as it is.
    if (!req.task.startsWith('animation.')) await pace();
    return this.heavy(req.task, r);
  }

  /**
   * A story over its cost share (PILOT-DRY step 4): REHEARSAL_HEAVY=<task>:<n>:<output tokens> makes the n-th call of
   * that task in this process report that many output tokens (a call that ran far longer than planned), so the story's
   * spend passes its share and the Autopilot's own budget check refuses its next step.
   */
  private heavy<T>(task: string, r: ObjectGenerationResult<T>): ObjectGenerationResult<T> {
    const [want, nth, tokens] = (process.env.REHEARSAL_HEAVY ?? '').split(':');
    if (!want || task !== want) return r;
    this.heavyCalls = (this.heavyCalls ?? 0) + 1;
    if (this.heavyCalls !== Number(nth)) return r;
    this.note(`${task} call ${nth}: reports ${tokens} output tokens (a call far longer than planned)`);
    return { ...r, meta: { ...r.meta, usage: [...(r.meta.usage ?? []).filter((u) => u.unit !== 'OUTPUT_TOKENS'), { unit: 'OUTPUT_TOKENS' as const, quantity: Number(tokens) }] } };
  }

  private heavyCalls: number | undefined;

  private async answerOf<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
    this.asked.push(req.task);
    const user = req.messages.map((m) => m.content).join('\n');
    // Only the call that stages the scenes: the storyboards of stories 2 to 4 carry the same note, and counting them
    // said that story 1's new video had read it whether or not it had (KI-985).
    if (req.task === 'animation.choreograph' && holdsWholeFix(user)) this.memory.next(FIX_READ);
    const answer = (object: unknown, out = 1_500): ObjectGenerationResult<T> => ({
      object: req.schema.parse(object),
      meta: meta(user, out, req.model),
    });
    // The topic ideas, with or without the channel's era policy (ERA-1 asks a channel with one under its own task).
    if (req.task === TOPIC_IDEAS_TASK || req.task === TOPIC_IDEAS_ERA_TASK) return this.mock.generateObject(req);
    if (req.task === EPISODE_PITCH_TASK) {
      // The theme is the owner's topic (code keeps the writer's wording only when it carries the topic's words).
      if (!this.pitch.answers.length) this.pitch.queue(pilotPitch('Money that stopped working'));
      const r = await this.pitch.generateObject(req);
      return { ...r, meta: meta(user, 3_000, req.model) };
    }
    if (req.task === EPISODE_PACKAGE_TASK) {
      // Kept for the report: what the Packager was asked (the rehearsal's scripted answer reads its story and claim lines).
      if (process.env.REHEARSAL_DIR) writeFileSync(resolve(process.env.REHEARSAL_DIR, 'package-prompt.txt'), user);
      return answer(episodePackage(user, req.system ?? ''), 600);
    }
    // COSTUME-2: the episode's costume, designed (drawn) and judged. The scripted designer draws a gilded top hat (the
    // library's top hat, its crown painted gold: a drawing in the costume contract) and the scripted Judge scores
    // every candidate above the bar, so the designed path (registered awaiting the owner, worn on big-reaction) runs.
    if (req.task === COSTUME_DRAW_TASK) {
      this.note('costume: the designer draws a gilded top hat (scripted)');
      return answer({ antennae: 'over', svg: gildedTopHat(), notes: 'A gilded banker’s top hat (rehearsal: the library’s top hat, its crown painted gold).' }, 3_000);
    }
    if (req.task === COSTUME_JUDGE_TASK) {
      const labels = req.messages.flatMap((m) => (m.images ?? []).map((i) => i.label)).filter((l): l is string => !!l);
      this.note(`costume: the Judge scores ${labels.length} candidate(s) 8 (scripted)`);
      return answer({ candidates: (labels.length ? labels : ['A']).map((label) => ({ label, scores: { onModel: 8, readsAtPhoneSize: 8, fitsTheme: 8, craft: 8, faceClear: 8 }, clean: true, notes: ['Scripted judgement (rehearsal).'] })) }, 300);
    }
    if (req.task === 'qa.episode.frames') return answer({ findings: [] }, 200);
    if (req.task === 'story.architect') {
      const failing = this.memory.fault('story-check');
      if (failing) this.note('story: the outline has a person nobody wrote about (its check fails)');
      this.architectOptions = { secondsPerSequence: 66, ...(failing ? { inventPerson: 'Hendrik Fakename' } : {}) };
    }
    if (req.task.startsWith('storyboard.') && this.memory.fault('model-busy')) {
      this.note(`${req.task}: the model answers that it is overloaded (once)`);
      throw new ProviderError('fake-ai', 'overloaded (rehearsal)', true, { status: 529 });
    }
    if (req.task === 'script.episode' || req.task === 'script.episode.repair') return answer(frameWriter(user), 2_000);
    if (req.task === 'script.episode.factCheck') {
      const open = this.memory.fault('presenter-check');
      if (open) this.note("presenter's lines: the fact checker leaves one critical note open");
      // Not the first section: it is the episode's title, which no writer changes.
      return answer(factCheckAnswer(open ? '2.1' : null), 300);
    }
    if (req.task.startsWith('animation.')) return answer(this.animation(req.task, user, req.system ?? ''), 2_000);
    if (req.task === judgeTask('ANIMATION')) this.renderEscalation();
    if (req.task === judgeTask('EPISODE') && this.memory.fault('judge-drop')) {
      // The digest names the stories already made, so that none of them is asked to go (KI-968): this answer does it.
      const made = /Already made and paid for: (\w+)/.exec(user)?.[1] ?? 'S1';
      this.note(`judge: the running order is sent back, and ${made}, a story already made, is to be dropped`);
      (this.judgements.EPISODE ??= []).unshift({
        verdict: 'SEND_BACK',
        score: 5,
        summary: 'One story does not fit the theme as the others do (rehearsal).',
        fixes: [{ target: `story:${made}`, instruction: 'Take this story out of the episode (rehearsal).' }],
      });
    }
    return super.generateObject(req);
  }

  /**
   * The story render failing a staging check (PILOT-DRY step 4, KI-360). On this base the Judge does not check a render's
   * staging (SCENE-2 adds it: a staging rule still broken after one re-render is ESCALATE, its summary naming the shot
   * and the rule). The rehearsal stands in for it: when $REHEARSAL_DIR/escalate-next-render exists, the next ANIMATION
   * judgement answers ESCALATE with SCENE-2's summary for the shot the file names (default SH001), and the file is
   * removed. Everything after it (the Autopilot's escalation, the Director's hold, the owner's answer) is the app's own.
   */
  private renderEscalation(): void {
    const file = resolve(process.env.REHEARSAL_DIR ?? '.', 'escalate-next-render');
    if (!existsSync(file)) return;
    const shot = readFileSync(file, 'utf8').trim() || 'SH001';
    rmSync(file);
    const summary = `The people rule (the story's people on screen for most of every shot) is still broken in shot ${shot} (nobody is on screen of its first 3.5 s). The render re-staged it itself and it was rendered again once with the reason (this is render 2): watch the shot and decide whether to accept it as it is or re-plan the shot in the storyboard`;
    this.note(`judge: the next render's judgement answers ESCALATE for ${shot} (SCENE-2's staging escalation, scripted on this base)`);
    (this.judgements.ANIMATION ??= []).unshift({ verdict: 'ESCALATE', summary, score: 5 });
  }

  /** Scenes the director sent back once: read again, they are good. */
  private readonly directed = new Set<string>();

  /** The director's read of the staging (stage/direct-review.ts): the first scene goes back once, the rest is good. */
  private directReview(user: string): unknown {
    const n = this.memory.count('casts');
    const keys = [...user.matchAll(/^## (\S+) \(/gm)].map((m) => m[1]!);
    return {
      scenes: keys.map((shotKey, i) => {
        const id = `${n}:${shotKey}`;
        const back = i === 0 && !this.directed.has(`${n}:`) && !this.directed.has(id);
        if (back) this.directed.add(id).add(`${n}:`);
        const issues = back ? ['The townsman only stands there: let him point (rehearsal).'] : [];
        return { shotKey, score: back ? 5 : 8, issues };
      }),
    };
  }

  /** The sample test's scripted animation answers (apps/api/src/sample.int.test.ts), with keys of their own per render. */
  private animation(task: string, user: string, system: string): unknown {
    if (task === 'animation.art-direction') {
      const n = this.memory.next('casts');
      const shots = [...user.matchAll(/^- (SH\d+):/gm)].map((m) => m[1]!);
      return {
        period: 'The story’s own time and place',
        characters: [
          { key: `townsman-${n}`, name: 'A townsman', subjectKey: null, alsoPlays: [], basis: 'GENERIC', reuse: false, description: 'a stout man in his forties', costume: 'a plain brown coat, a waistcoat and a flat cap', features: 'a round face and bushy eyebrows', role: 'an ordinary person of the story', genericFigure: null },
          { key: `official-${n}`, name: 'An official', subjectKey: null, alsoPlays: [], basis: 'GENERIC', reuse: false, description: 'a thin woman in her fifties', costume: 'a dark official coat with brass buttons', features: 'a sharp nose and small spectacles', role: 'the authority of the story', genericFigure: null },
        ],
        props: [{ key: `coin-purse-${n}`, name: 'A purse of coins', description: 'a small leather purse full of coins', reuse: false, sizeVsPerson: 0.12 }],
        sets: [{ key: `market-${n}`, name: 'Market square', description: 'a busy market square with stalls', reuse: false, shots: shots.length ? shots : ['SH001'] }],
        unseen: [],
        notes: [],
      };
    }
    if (task === 'animation.cast-qa') {
      return {
        singleFigure: true,
        fullBody: true,
        plainWhiteBackground: true,
        matchesStyleAnchor: true,
        periodAppropriate: true,
        noText: true,
        keyoutClean: true,
        resemblesPresenter: false,
        rightPlace: true,
        matchesProportions: true,
        drawingDefects: [],
        offBrief: [],
        parts: ONE_PERSON,
        otherThings: [],
        objectDefects: [],
        issues: [],
      };
    }
    if (task === 'animation.cast-recheck') return recheckAnswer(user);
    if (task === 'animation.gap-reader') return gapAnswer(user);
    if (task === 'animation.direct-review') return this.directReview(user);
    if (task === 'animation.cast-review') return { consistent: true, distinguishable: true, periodAppropriate: true, flagged: [], notes: [] };
    if (task === 'animation.set-surfaces') return { floorY: 0.92, surfaces: [{ label: 'a market stall table', y: 0.66, x0: 0.6, x1: 0.8 }] };
    if (task === 'animation.look-judge') return { scenes: [...user.matchAll(/^- (SH\d+)/gm)].map((m) => ({ id: m[1]!, styleMatch: 8, legibility: 8, composition: 8, onBrief: 8, physics: 8, issues: [] })) };
    if (task !== 'animation.choreograph') throw new Error(`ScriptedAI: no scripted answer for ${task}`);
    const n = this.memory.count('casts');
    const sound = system.includes('THE SOUND\n');
    const popsOff = system.includes('NO WORDS ON THE PICTURE: the answer has no pops');
    const shots = [...user.matchAll(/^SHOT (SH\d+)[^\n]*\n([\s\S]*?)(?=^SHOT |(?![\s\S]))/gm)].map((m) => ({
      key: m[1]!,
      words: [...m[2]!.matchAll(/\bw\d+\b/g)].map((w) => w[0]),
      heard: heardIn(m[2]!),
    }));
    const coins = ({ heard, words: all }: (typeof shots)[number]) => ({
      cue: cueAt(heard, 1),
      what: 'coins clinking in a purse',
      at: heard[1]?.id ?? all[Math.min(all.length - 1, 1)]!,
      length: 'short' as const,
    });
    // The staging rehearsals (PILOT-DRY step 4): on the second story render, the first shot is first answered with nobody
    // on stage (the staging check sends it back once, and the re-staging answer has its people); on the third, the first
    // shot's people come on only after 70% of it, in every answer (the check still fails after the re-staging).
    return {
      scenes: shots.map((shot, i) => {
        const w = (k: number) => shot.words[Math.min(shot.words.length - 1, k)]!;
        const id = `${n}:${shot.key}`;
        const again = this.staged.has(id);
        this.staged.add(id);
        const first = i === 0 && shots[0]!.key === shot.key && /^SH0*1$/.test(shot.key);
        const empty = n === 2 && first && !again;
        const late = n === 3 && first ? Math.floor(shot.words.length * 0.7) : 0;
        if (empty) this.note(`render ${n} ${shot.key}: answered with nobody on stage (first answer)`);
        if (late) this.note(`render ${n} ${shot.key}: people enter at word ${late} of ${shot.words.length}${again ? ' (re-staging answer)' : ''}`);
        return {
          shotKey: shot.key,
          set: `market-${n}`,
          colour: '#e9d3a8',
          actors: empty
            ? []
            : [
                { id: 'a', character: `townsman-${n}`, subjectKey: null, x: 0.36, height: 0.6, flip: false, enter: { at: w(late), from: late ? 'left' : 'none' }, exit: null, poses: [{ at: w(late + 3), pose: 'point' }], talk: [], hops: [w(late + 2)], sizeGag: false },
                { id: 'b', character: `official-${n}`, subjectKey: null, x: 0.62, height: 0.58, flip: true, enter: { at: w(late), from: late ? 'right' : 'none' }, exit: null, poses: [], talk: [], hops: [], sizeGag: false },
              ],
          props: [{ id: 'p', prop: `coin-purse-${n}`, height: 0.1, keys: [{ at: w(1), x: 0.7, y: 0.66, rotation: 0 }], arc: 0, landing: 'none', placement: 'rests' }],
          ...(popsOff ? {} : { pops: [] }),
          shapes: [],
          camera: i % 3 === 0 ? [{ at: w(0), zoom: 1, x: 0.5, y: 0.5, ease: 'smooth' }, { at: w(5), zoom: 1.08, x: 0.5, y: 0.5, ease: 'smooth' }] : [],
          ...(sound
            ? { sound: { ambience: 'a busy market square, murmuring crowd', effects: i % 2 ? [] : [coins(shot)] } }
            : {}),
        };
      }),
      newCast: { characters: [], poses: [{ character: `townsman-${n}`, pose: 'point', description: null }], props: [], sets: [] },
    };
  }
}

/** One person as the picture check counts them. */
const ONE_PERSON = { heads: 1, arms: 2, hands: 2, legs: 2, eyes: 2 };

/** The words a shot is heard over, with their ids, as the choreographer's prompt lists them. */
const heardIn = (shot: string): { id: string; text: string }[] =>
  [...(/words heard \(id text\): ([^\n]*)/.exec(shot)?.[1] ?? '').matchAll(/\b(w\d+) (\S+)/g)].map((w) => ({
    id: w[1]!,
    text: w[2]!,
  }));

/** The heard words around the i-th, as an effect quotes the words it sits on. */
const cueAt = (heard: readonly { text: string }[], i: number): string =>
  heard.slice(Math.max(0, i - 2), i + 2).map((h) => h.text).join(' ') || 'the purse of coins';

/** The re-check of drawings approved before (cast/qa.ts): every drawing the prompt names is one whole person. */
export function recheckAnswer(prompt: string) {
  const named = /^Images: (.*)$/m.exec(prompt)?.[1] ?? '';
  const drawings = [...named.matchAll(/DRAWING ([A-Z])\b/g)].map((m) => m[1]!);
  return {
    drawings: drawings.map((drawing) => ({
      drawing,
      otherThings: [],
      parts: ONE_PERSON,
      drawingDefects: [],
      carries: [],
      // Only a drawing the look judge complained about is asked whether that is in the drawing itself: it is not.
      seen: prompt.includes(`CLAIM for DRAWING ${drawing}:`) ? false : null,
    })),
  };
}

/** The gap reader (stage/gap-reader.ts): every white area it is asked about is a part of the drawing. */
export function gapAnswer(prompt: string) {
  const colours = /coloured areas of this picture: ([A-Z, ]+)\./.exec(prompt)?.[1]?.split(',') ?? [];
  return { areas: colours.map((c) => ({ colour: c.trim(), what: 'white cloth (rehearsal)', verdict: 'THING' })) };
}

/** What the fact checker's one critical note says. */
const UNSOURCED = 'No source says this (rehearsal).';

/** A fact check with nothing to say, or with one critical note on the block `open` that it does not put right. */
export function factCheckAnswer(open: string | null) {
  return {
    verdict: open
      ? 'One line says more than its evidence does (rehearsal).'
      : 'Every fact is worded as its evidence allows (rehearsal).',
    issues: open
      ? [
          {
            ref: open,
            severity: 'CRITICAL' as const,
            kind: 'UNSUPPORTED_STATEMENT' as const,
            note: UNSOURCED,
          },
        ]
      : [],
    edits: [],
    removals: [],
    insertions: [],
  };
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
  // The part that asks the viewer to subscribe, where the channel has the presenter do so (SW-055).
  const asks = /^(?:WRITE |keep  )?\d+\. (T\d+) — .*; it opens with the ask to subscribe/m.exec(prompt)?.[1];
  const welcome = prompt.includes(UNSOURCED) ? WELCOME_AGAIN : FRAMING[2]!;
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
    if (p.key === 'INTRO') {
      const hello = block(welcome, [], 'FRAMING', 'excited', 'presenting');
      const promise = block(FRAMING[4]!, [], 'FRAMING', 'excited', 'shrug_laugh');
      return { key: p.key, blocks: fill([hello, block(FRAMING[3]!), promise], p.aim, p.max) };
    }
    if (p.key === 'CONCLUSION') {
      const landings = stories.flatMap((s) => established(s.payoff).slice(0, 1)).map((c) => block(c.statement, [c.key], 'DOCUMENTED', 'shocked', 'shocked'));
      return { key: p.key, blocks: fill([block(FRAMING[7]!, [], 'FRAMING', 'thinking', 'front'), ...landings, block(FRAMING[8]!, [], 'FRAMING', 'excited', 'presenting')], p.aim, p.max) };
    }
    const n = Number(p.key.slice(1));
    const next = stories[n];
    const hook = next ? established(next.tease).slice(1, 2).concat(established(next.tease).slice(0, 1)).slice(0, 1) : [];
    const ask = p.key === asks ? [block(SUBSCRIBE)] : [];
    const turn = hook.map((c) => block(c.statement, [c.key], 'DOCUMENTED', 'investigating', 'presenting'));
    // The line about the story just told, where the part has room for it beside what it has to say.
    const room = p.max - words([...ask, ...turn].map((b) => b.text).join(' '));
    const own = words(FRAMING[5]!) <= room ? [block(FRAMING[5]!, [], 'FRAMING', 'thinking', 'front')] : [];
    return { key: p.key, blocks: fill([...ask, ...own, ...turn], p.aim, p.max) };
  });
  return { parts: out };
}

/** The scripted designer's costume: the library's top hat with its crown gilded (the costume contract's own drawing). */
function gildedTopHat(): string {
  const file = resolve(import.meta.dirname, '../../brand/say-what/costumes/costume_top-hat.svg');
  return readFileSync(file, 'utf8')
    .replace('data-costume="top-hat"', 'data-costume="gilded-top-hat"')
    .replace(/<title>[^<]*<\/title>/, '<title>Say What? topic costume: a gilded banker’s top hat</title>')
    .replace(/<desc>[^<]*<\/desc>/, '<desc>A designed topic costume (rehearsal): the top hat, its crown painted gold.</desc>')
    .replaceAll('#26262E', '#C9A227')
    .replaceAll('#33333C', '#B08A1E')
    .replaceAll('#45454F', '#E8C860');
}

/** The thumbnails' layouts the Packager's instructions ask for, in their order ("one per layout: banner-scene: …"). */
function layoutsAsked(system: string): string[] {
  const line = system.split('\n').find((l) => l.startsWith('THUMBNAILS (exactly')) ?? '';
  const at = (l: string) => line.indexOf(`${l}:`);
  return THUMBNAIL_LAYOUTS.filter((l) => at(l) >= 0).sort((a, b) => at(a) - at(b));
}

/** The episode Packager, scripted: titles and thumbnails from each story's ESTABLISHED claims, as its prompt lists them. */
export function episodePackage(prompt: string, system = '') {
  const stories: { key: string; title: string; claims: ListedClaim[] }[] = [];
  for (const l of prompt.split('\n')) {
    const s = /^- ([A-Z]+\d+): (.+)$/.exec(l);
    if (s) stories.push({ key: s[1]!, title: s[2]!, claims: [] });
    // A claim's key is the story's and its own ("S1:C002").
    const c = /^ {2}- ((?:[A-Z]+\d+:)?C\d+) \[([A-Z_]+)(?: · PAYOFF)?\] (.+)$/.exec(l);
    if (c && stories.length) stories.at(-1)!.claims.push({ key: c[1]!, verdict: c[2]!, statement: c[3]! });
  }
  const firm = stories.map((s) => ({ ...s, claims: s.claims.filter((c) => c.verdict === 'ESTABLISHED' && !/\d/.test(c.statement)) }));
  const titleOf = (c: ListedClaim) => {
    const t = c.statement.replace(/\.$/, '').split(/\s+/).slice(0, 11).join(' ');
    return t.charAt(0).toUpperCase() + t.slice(1);
  };
  const keyOf = (s: { key: string }, c: ListedClaim) => (c.key.includes(':') ? c.key : `${s.key}:${c.key}`);
  const titles = firm.flatMap((s) => s.claims.slice(0, 2).map((c) => ({ text: titleOf(c), claimKeys: [keyOf(s, c)] }))).slice(0, 5);
  // The channel's own layouts (THUMB-1's banner-scene, big-reaction, subject-dominant on Say What?), else the old three.
  const asked = layoutsAsked(system);
  const layouts = asked.length ? asked : ['subject-dominant', 'character-side', 'mascot-reaction'];
  // big-reaction's fallback from the library: the top hat when offered, else the first piece the prompt lists.
  const offered = [...(/^- costume: .*?null when none fits: (.*?); null for the other layouts\./m.exec(system)?.[1] ?? '').matchAll(/(?:^|; )([a-z0-9-]+) \(/g)].map((m) => m[1]!);
  const fallback = offered.includes('top-hat') ? 'top-hat' : (offered[0] ?? null);
  const withClaims = firm.filter((s) => s.claims.length);
  const words = (s: { title: string }, n: number) => s.title.toUpperCase().replace(/[^A-Z ]/g, '').split(/\s+/).filter(Boolean).slice(-n).join(' ') || 'SAY WHAT';
  const thumbnails = layouts.slice(0, 3).flatMap((layout, i) => {
    const s = withClaims[i % Math.max(1, withClaims.length)];
    if (!s) return [];
    const base = { layout, claimKeys: [keyOf(s, s.claims[0]!)], story: s.key };
    if (layout === 'big-reaction') return [{ ...base, text: words(s, 2), mascotPose: 'shocked', expression: 'shocked', costume: fallback, costumeDesign: { name: 'a gilded banker’s top hat', setting: 'the treasuries and markets of the stories, 301 AD to 1902' } }];
    if (layout === 'banner-scene') {
      const text = words(s, 3);
      return [{ ...base, text, mascotPose: 'presenting', keyWord: text.split(' ').at(-1)!, expression: 'excited' }];
    }
    return [{ ...base, text: words(s, 3), mascotPose: layout === 'subject-dominant' ? null : i === 1 ? 'presenting' : 'shocked' }];
  });
  return {
    titles,
    lead: 'Money that stopped meaning what everyone thought it meant, and the people who noticed first (rehearsal).',
    summary: 'A bounty, an edict and a clipped coin: true stories of money that stopped working (rehearsal).',
    thumbnails,
    tags: ['money', 'strange history', 'say what'],
    notes: ['Scripted package for the pilot rehearsal.'],
  };
}
