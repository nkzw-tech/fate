/**
 * The persistence key for a signed-in user. The client uses it to keep each
 * user's saved data apart, and the server uses it as the mutation receipt scope,
 * so both sides must produce the same value.
 */
export function getVoidFatePersistenceKey(userId: string, prefix = 'void-fate') {
  return `${prefix}:user:${userId}`;
}
