import { scriptStyleProfile, type ScriptStyleProfile } from '@docengine/core';
import type { Database, Tx } from '@docengine/database';

/**
 * The script style of a project's channel (its newest guide version), read by
 * every writing stage. A project in no channel, or a guide without a style, is
 * written as a DOCUMENTARY (the pipeline as it was).
 */
export async function projectScriptStyle(db: Database | Tx, projectId: string): Promise<ScriptStyleProfile> {
  const project = await db.project.findUnique({ where: { id: projectId }, select: { channelId: true } });
  if (!project?.channelId) return scriptStyleProfile(null);
  const guide = await db.channelStyleGuide.findFirst({ where: { channelId: project.channelId }, orderBy: { version: 'desc' }, select: { scriptStyle: true } });
  return scriptStyleProfile(guide?.scriptStyle ?? null);
}
