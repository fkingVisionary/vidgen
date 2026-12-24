import type { Database } from '@docengine/database';
import type { CastLibrary } from '../cast/service.ts';
import type { CastIndex } from './types.ts';

/**
 * What the estimate leaves out of the library: the approved pictures a render draws again for the channel's image model,
 * and the props it draws again as the object alone (KI-848).
 */
export interface OwedByModel {
  /** The library as the estimate counts it: what owes the model is missing, so it is counted as a picture to paint. */
  cast: CastIndex;
  /** How many approved pictures owe the model (people, poses, props and places) or are props drawn again alone. */
  owed: number;
}

/**
 * The library without the approved pictures a render draws again because they were drawn with another image model
 * (MODEL-2, SW-050, KI-680). A render paints them again with their checks (CastLibrary.owesModel), so the estimate
 * counts them as it counts any picture missing from the library: a person who owes it is a new person with their
 * talking pose and the poses the story acts, a pose a new pose, a prop or a place a new one. Nothing owes the model
 * with a MOCK image provider, or when the channel's model is the one its pictures were drawn with. A prop drawn from a
 * description that put it somewhere is drawn again once as the object alone (CastLibrary.owesAlone, KI-848), and is
 * counted the same way. With none of these, the library is returned as it was.
 */
export async function withoutOwed(db: Database, lib: CastLibrary, channelId: string, cast: CastIndex): Promise<OwedByModel> {
  const [characters, props, sets] = await Promise.all([
    db.castCharacter.findMany({
      where: { channelId, status: 'APPROVED', key: { in: cast.characters.map((c) => c.key) } },
      select: { key: true, status: true, qa: true, styleGuideId: true, poses: { where: { status: 'APPROVED' }, select: { poseKey: true, status: true, qa: true } } },
    }),
    db.castProp.findMany({ where: { channelId, status: 'APPROVED', key: { in: cast.props.map((p) => p.key) } }, select: { key: true, status: true, qa: true, styleGuideId: true, description: true } }),
    db.castSet.findMany({ where: { channelId, status: 'APPROVED', key: { in: cast.sets.map((s) => s.key) } }, select: { key: true, status: true, qa: true, styleGuideId: true } }),
  ]);
  let owed = 0;
  const owedPeople = new Set<string>();
  const owedPoses = new Map<string, Set<string>>();
  for (const c of characters) {
    const poses = new Set<string>();
    for (const p of c.poses) if (await lib.owesModel(p)) poses.add(p.poseKey);
    if (await lib.owesModel(c)) {
      owedPeople.add(c.key);
      owed += 1 + poses.size;
    } else if (poses.size) {
      owedPoses.set(c.key, poses);
      owed += poses.size;
    }
  }
  const owedKeys = async (rows: readonly { key: string; status: string; qa: unknown; styleGuideId: string; description?: string }[]): Promise<Set<string>> => {
    const keys = new Set<string>();
    for (const r of rows) if ((r.description !== undefined && lib.owesAlone({ ...r, description: r.description })) || (await lib.owesModel(r))) keys.add(r.key);
    owed += keys.size;
    return keys;
  };
  const [owedProps, owedSets] = [await owedKeys(props), await owedKeys(sets)];
  if (!owed) return { cast, owed };
  // One also asked for by the owner (KI-966) is one picture, counted as missing.
  const asked = cast.asked?.filter(({ kind, key }) => {
    const [own, pose] = key.split('/') as [string, string | undefined];
    return kind === 'prop' ? !owedProps.has(own) : kind === 'set' ? !owedSets.has(own) : !owedPeople.has(own) && !(pose && owedPoses.get(own)?.has(pose));
  });
  return {
    cast: {
      ...(asked?.length ? { asked } : {}),
      characters: cast.characters.filter((c) => !owedPeople.has(c.key)).map((c) => (owedPoses.has(c.key) ? { ...c, poses: c.poses.filter((p) => !owedPoses.get(c.key)!.has(p)) } : c)),
      props: cast.props.filter((p) => !owedProps.has(p.key)),
      sets: cast.sets.filter((s) => !owedSets.has(s.key)),
    },
    owed,
  };
}
