import type { useGameStore } from '@/stores/useGameStore';
import { getTelemetryUrl, isTelemetryEnabled, APP_VERSION } from '@/lib/env';

type GameState = ReturnType<typeof useGameStore.getState>;

// Sent automatically once per finished game when telemetry is enabled on the server.
export const sendTelemetry = (state: GameState) => {
  const url = getTelemetryUrl();
  const { selectedDeck, customDeck, gameStartTime, gameEndTime, gameId } = state;
  if (!isTelemetryEnabled() || !url || !selectedDeck || !gameStartTime || !gameEndTime) return;

  // Same estimate as SetupPage
  const difficultyFactor = { easy: 6, medium: 5, hard: 4 }[selectedDeck.difficulty] || 5;

  const payload = {
    session_id: gameId || 'ygr-unknown',
    timestamp: new Date().toISOString(),
    app_version: APP_VERSION,
    interface_language: state.language,
    deck_id: selectedDeck.id,
    deck_difficulty: selectedDeck.difficulty,
    deck_total_words: selectedDeck.words?.length || 0,
    is_custom_deck: selectedDeck.id === customDeck?.id,
    total_words_played: state.words.length,
    total_passes: state.totalPasses,
    total_undos: state.totalUndos,
    estimated_duration_min: Math.round((state.words.length * 3) / difficultyFactor),
    duration_total_min: Math.max(1, Math.round((gameEndTime - gameStartTime) / 60000)),
    duration_active_min: Math.max(0, Math.round(state.activePlaySeconds / 60)),
    scores: state.teams.map((team, index) => ({
      team_id: index + 1,
      score: team.score,
    })),
    verification_code: gameId?.split('-').pop()?.toUpperCase() || 'UNKNOWN',
  };

  // keepalive lets the request finish even if the player leaves the scoreboard right away
  fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    keepalive: true,
  })
    .then((response) => {
      if (!response.ok) console.error('Failed to send telemetry');
    })
    .catch((error) => console.error('Error sending telemetry:', error));
};
