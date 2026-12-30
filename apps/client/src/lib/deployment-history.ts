/** Keep a user's current selection, otherwise honor a link to a specific build. */
export function selectDeployment(
  deployments: { _id: string }[],
  current: string | null,
  requested: string | null,
  latest = false,
): string | null {
  if (!latest) {
    if (deployments.some(item => item._id === current)) return current;
    if (deployments.some(item => item._id === requested)) return requested;
  }
  return deployments[0]?._id ?? null;
}

/** Add refreshed or older builds to the ones on screen, newest first. */
export function mergeDeployments<T extends { _id: string; createdAt: string }>(current: T[], incoming: T[]): T[] {
  const merged = new Map(current.map(item => [item._id, item]));
  incoming.forEach(item => merged.set(item._id, item));
  return Array.from(merged.values()).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}
