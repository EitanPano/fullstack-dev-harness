// Runs `task(item)` for every item with at most `limit` running at once; the results keep the
// items' order whatever order the tasks finish in. A task that throws stops new starts, and the
// pool rejects with that error only once the running tasks have finished: a caller that then
// gives up leaves no step still writing its result or holding a process.
export async function pool(items, limit, task) {
  const results = new Array(items.length)
  let next = 0
  let failure
  const worker = async () => {
    while (next < items.length && failure === undefined) {
      const index = next++
      try {
        results[index] = await task(items[index])
      } catch (error) {
        failure ??= { error }
      }
    }
  }
  const workers = Array.from({ length: Math.min(limit, items.length) }, worker)
  await Promise.all(workers)
  if (failure !== undefined) throw failure.error
  return results
}
