import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const LOCAL_ENTRY = join(dirname(fileURLToPath(import.meta.url)), 'compositions', 'entry.ts');

/**
 * The compositions' entry point (TypeScript source, bundled by Remotion's
 * webpack): next to this file in the workspace; from the installed package
 * when this file was itself bundled into another program (the API's dist),
 * whose image ships packages/render/src. RENDER_ENTRY_POINT overrides both.
 */
export const renderEntryPoint = (): string => {
  if (process.env.RENDER_ENTRY_POINT) return process.env.RENDER_ENTRY_POINT;
  if (existsSync(LOCAL_ENTRY)) return LOCAL_ENTRY;
  return fileURLToPath(import.meta.resolve('@docengine/render/entry'));
};

/**
 * packages/render (its src, fonts and package.json): two levels above the
 * compositions' entry, wherever this code runs. Never this file's own
 * directory: bundled into the API, that is apps/api/dist (KI-23's chunk
 * identity reads the source the render bundle is built from).
 */
export const renderPackageDir = (): string => resolve(dirname(renderEntryPoint()), '..', '..');

/** packages/core/src beside it: where the compositions' '@docengine/core' values are declared (the image ships it). */
export const coreSourceDir = (): string => resolve(renderPackageDir(), '..', 'core', 'src');
