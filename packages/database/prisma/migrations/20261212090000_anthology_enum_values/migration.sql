-- Anthology episodes (docs/design/ANTHOLOGY_EPISODES.md §2.1, §2.2), part 1 of 2: new values on existing enums
-- only. They sit in their own migration because a value added inside a transaction cannot be used in that same
-- transaction; 20261212100000_anthology_episodes uses them. Additive only: no existing row changes meaning.

-- Artifact side jobs on an episode's frame project: the themed pitch, the connective segments' render, the
-- assembly of the master, and the independent final QA of one cut.
ALTER TYPE "JobType" ADD VALUE 'EPISODE_PITCH';
ALTER TYPE "JobType" ADD VALUE 'EPISODE_FRAME_RENDER';
ALTER TYPE "JobType" ADD VALUE 'EPISODE_ASSEMBLE';
ALTER TYPE "JobType" ADD VALUE 'EPISODE_QA';

-- The Judge's new gates: a story candidate after its research, an episode's running order, and the assembled
-- episode with its package.
ALTER TYPE "JudgeGate" ADD VALUE 'COMMISSION';
ALTER TYPE "JudgeGate" ADD VALUE 'EPISODE';
ALTER TYPE "JudgeGate" ADD VALUE 'EPISODE_FINAL';

-- Recorded only, never produced by a model: code decided a candidate is not commissioned.
ALTER TYPE "JudgeVerdict" ADD VALUE 'REJECT';

-- The brand asset registry's kinds (a vector master such as the mascot, a brand font). Nothing reads them yet.
-- Positioned before OTHER, as in the schema.
ALTER TYPE "AssetKind" ADD VALUE 'VECTOR' BEFORE 'OTHER';
ALTER TYPE "AssetKind" ADD VALUE 'FONT' BEFORE 'OTHER';
