// The persisted game state (one row in Notion).
export const defaultState = () => ({
  status: 'lobby', round: 0, voteOpen: false, cursor: null, pendingBonus: {}, elimSeq: 0,
  peaceActive: false, peaceUsed: false, peaceAt: null, peaceBy: null,
  paused: false, pausedAt: null, shiftMs: 0, skipDay: null, endedAt: null, schedule: null,
  // lifecycle: lobby -> scheduled -> briefing -> active (paused is a flag) -> ended
  grid: null,                                                  // grid side, fixed when the game starts
  settings: { minPlayers: null, gridSize: null, expectedPlayers: null, showKiller: false }, // host-editable (showKiller at any time, the rest in the lobby); survive resets
  startedAt: null, mapAt: null, mapOpenedAt: null, activateAt: null,
});
