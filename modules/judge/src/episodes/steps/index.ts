import type { EpisodeStatus } from '@docengine/core';
import type { Handler } from '../director-ctx.ts';
import { assembling } from './assembling.ts';
import { awaiting } from './awaiting.ts';
import { closed } from './closed.ts';
import { commissioning } from './commissioning.ts';
import { narrating } from './narrating.ts';
import { ordering } from './ordering.ts';
import { pitching } from './pitching.ts';
import { producing } from './producing.ts';
import { qa } from './qa.ts';
import { scripting } from './scripting.ts';

/**
 * The Director's dispatch table: one handler per episode status, written once. A later package builds a status by
 * replacing its handler file (ordering.ts, narrating.ts, producing.ts: A5b2; assembling.ts, qa.ts, awaiting.ts: A5b3)
 * and never edits this table or director.ts. Each handler's action and load types are its own; the Director passes a
 * decision's action back only to the handler that made it.
 */

export type AnyHandler = Handler<any, any>;

export const HANDLERS: Readonly<Record<EpisodeStatus, AnyHandler>> = {
  PITCHING: pitching,
  PITCHED: pitching,
  DENIED: closed,
  COMMISSIONING: commissioning,
  SCRIPTING: scripting,
  ORDERING: ordering,
  NARRATING: narrating,
  PRODUCING: producing,
  ASSEMBLING: assembling,
  QA: qa,
  AWAITING_APPROVAL: awaiting,
  APPROVED: awaiting,
  PUBLISHED: awaiting,
  REJECTED: closed,
  CANCELLED: closed,
};

/** Where the Director stops for good: nothing more is made (a closed episode's members are archived first). */
export const CLOSED_STATUSES: readonly EpisodeStatus[] = ['DENIED', 'PUBLISHED', 'REJECTED', 'CANCELLED'];
