import type { PresenterHeadExpression, PresenterMouthKey, PresenterPoseFile } from '@docengine/core';

/**
 * The roles of the brand asset registry (brand.ts), pure so a profile can be
 * written from them without the database: what each registered file is.
 */

/** The roles of a channel's registered brand files. */
export const brandRole = {
  mascotMaster: 'mascot.master',
  mascotHead: (expression: PresenterHeadExpression) => `mascot.head.${expression}`,
  mascotPose: (pose: PresenterPoseFile) => `mascot.pose.${pose}`,
  mascotMouth: (mouth: PresenterMouthKey) => `mascot.mouth.${mouth}`,
  mascotView: (view: string) => `mascot.view.${view}`,
  logo: (name: string) => `logo.${name}`,
  logoOutlined: (name: string) => `logo.outlined.${name}`,
  font: (family: string, weight: string) => `font.${family}-${weight}`,
  /** A topic costume worn on the mascot's head in thumbnails (THUMB-1: a separate piece over his approved art). */
  costume: (key: string) => `costume.${key}`,
} as const;

/** A role as a profile's brand asset key: its dots and underscores as hyphens (`mascot.mouth.default_closed` → `mascot-mouth-default-closed`). */
export const brandAssetKey = (role: string): string => role.replace(/[._]/g, '-');
