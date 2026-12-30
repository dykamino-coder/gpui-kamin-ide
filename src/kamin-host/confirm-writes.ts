/** Live barriers fail as soon as any writer refuses. Actual shutdown keeps
 * draining independent writers until the supervisor's shared deadline. */
export async function confirmWrites(writes: Promise<boolean>[], closing = false): Promise<boolean> {
  if (closing) {
    const results = await Promise.allSettled(writes)
    return results.every(result => result.status === "fulfilled" && result.value)
  }
  try {
    await Promise.all(writes.map(async write => {
      if (!await write) throw new Error("Write unconfirmed")
    }))
    return true
  } catch { return false }
}
