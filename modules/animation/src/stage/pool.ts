/**
 * `work` over `items`, at most `size` of them at once, each taken in the list's order. The first error stops every
 * worker from taking another item (those in hand are finished first) and is the pool's error: with a size of one, the
 * items are worked one after another and the first failure ends the run, as a plain loop would.
 */
export async function eachInPool<T>(items: readonly T[], size: number, work: (item: T, index: number) => Promise<void>): Promise<void> {
  let next = 0;
  let halt: { err: unknown } | null = null;
  const worker = async () => {
    while (!halt && next < items.length) {
      const index = next++;
      try {
        await work(items[index]!, index);
      } catch (err) {
        halt ??= { err };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(Math.floor(size), items.length)) }, worker));
  if (halt) throw (halt as { err: unknown }).err;
}
