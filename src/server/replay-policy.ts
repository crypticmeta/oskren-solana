/** Replay is an explicit local/test fixture, never a public Demo data source. */
export function replayFixturesEnabled(): boolean {
  return (
    process.env.NODE_ENV !== "production" &&
    process.env.ALLOW_REPLAY_FIXTURES === "true"
  );
}
