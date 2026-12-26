import type { Prisma } from './generated/prisma/client.ts';

export { createDatabase, type Database, type DatabaseOptions } from './client.ts';
// PrismaClient, the Prisma namespace, model types (Project, Job, …) and DB enums.
export * from './generated/prisma/client.ts';

/** Client handed to `db.$transaction(async (tx) => …)` callbacks. */
export type Tx = Prisma.TransactionClient;

/** KI-992: which storyboards are of a whole story, and where a story whose storyboard was approved as a preview stands. */
export { APPROVED_WHOLE_BOARD, WHOLE_BOARD, atTheirBoard, wholeBoardSql } from './whole-board.ts';
