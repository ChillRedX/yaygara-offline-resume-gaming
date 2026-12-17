import { beforeEach, describe, expect, mock, test } from 'bun:test';
import type { Word } from '@/types';
import { shuffle } from '@/lib/utils';

const memory = new Map<string, string>();
globalThis.localStorage = {
  getItem: (key: string) => memory.get(key) ?? null,
  setItem: (key: string, value: string) => void memory.set(key, value),
  removeItem: (key: string) => void memory.delete(key),
} as Storage;
// The real sound manager needs a browser AudioContext
mock.module('@/lib/sound', () => ({
  soundManager: new Proxy({}, { get: () => () => {} }),
}));
const track = mock(() => {});
const sendTelemetry = mock(() => {});
mock.module('@/lib/analytics', () => ({ track }));
mock.module('@/lib/telemetry', () => ({ sendTelemetry }));
const { loadSavedMatch, useGameStore } = await import('./useGameStore');

const words: Word[] = [
  { term: 'a', hint: '', difficulty: 1 },
  { term: 'b', hint: '', difficulty: 2 },
  { term: 'c', hint: '', difficulty: 3 },
];
const store = () => useGameStore.getState();

beforeEach(() => {
  track.mockClear();
  sendTelemetry.mockClear();
  store().resetGame();
  store().setTeamCount(2, { adjectives: ['Red'], nouns: ['Fox'] });
  store().startGame(words);
  store().startTurn();
});

describe('useGameStore', () => {
  test('setTeamCount terminates when there are fewer names than teams', () => {
    expect(store().teams).toHaveLength(2);
  });

  test('guessing every word scores difficulty and grants bonus time', () => {
    store().handleCorrect();
    store().handleCorrect();
    store().handleCorrect();
    expect(store().teams[0].score).toBe(6);
    expect(store().gameStatus).toBe('turn-summary');
    expect(store().turnEndReason).toBe('words-exhausted');
    expect(store().bonusTime).toBe(store().turnDuration);

    store().proceedToNextTurn();
    expect(store().round).toBe(2);
    expect(store().currentTeamIndex).toBe(0); // bonus turn keeps the same team
    expect(store().unseenWords).toHaveLength(3);
  });

  test('undo restores a guessed word and its points', () => {
    const word = store().currentWord!;
    store().handleCorrect();
    store().undoLastAction();
    expect(store().currentWord).toEqual(word);
    expect(store().teams[0].score).toBe(0);
    expect(store().totalUndos).toBe(1);
  });

  test('undo with nothing to undo is a no-op', () => {
    store().undoLastAction();
    expect(store().totalUndos).toBe(0);
  });

  test('pass keeps every word in play', () => {
    store().handlePass();
    const inPlay = [store().currentWord!, ...store().unseenWords].map((w) => w.term).sort();
    expect(inPlay).toEqual(['a', 'b', 'c']);
    expect(store().totalPasses).toBe(1);
  });

  test('game ends after round 3', () => {
    for (let round = 1; round <= 3; round++) {
      while (store().currentWord) store().handleCorrect();
      store().proceedToNextTurn();
      if (round < 3) store().startTurn();
    }
    expect(store().gameStatus).toBe('game-over');
    expect(store().teams[0].score).toBe(18);
    expect(loadSavedMatch()).toBeNull();

    expect(sendTelemetry).toHaveBeenCalledTimes(1);
    expect(track).toHaveBeenLastCalledWith('game_complete', expect.objectContaining({
      winner_team: 1,
      team_count: 2,
      word_count: 3,
    }));

    // Calling it again after game over must not resend
    store().proceedToNextTurn();
    expect(sendTelemetry).toHaveBeenCalledTimes(1);
  });

  test('starting a game tracks game_start without team names', () => {
    expect(track).toHaveBeenCalledTimes(1);
    const [name, props] = track.mock.calls[0] as unknown as [string, Record<string, unknown>];
    expect(name).toBe('game_start');
    expect(props).toMatchObject({ team_count: 2, word_count: 3, custom_deck: false });
    expect(JSON.stringify(props)).not.toContain('Red Fox');
  });

  test('saves active match progress and restores it after leaving the game', () => {
    store().handleCorrect();
    store().tick();
    const savedMatch = loadSavedMatch();
    expect(savedMatch).toMatchObject({
      gameId: store().gameId,
      gameStatus: 'playing',
      round: 1,
      currentTeamIndex: 0,
      timeLeft: store().timeLeft,
      teams: store().teams,
      playedDeckProgress: store().playedDeckProgress,
    });

    store().resetGame();
    expect(loadSavedMatch()).toMatchObject({ gameId: savedMatch?.gameId });
    expect(store().resumeSavedMatch()).toBe(true);
    expect(store().gameStatus).toBe('playing');
    expect(store().timeLeft).toBe(savedMatch?.timeLeft);
    expect(store().currentWord).toEqual(savedMatch?.currentWord);
  });

  test('starting a new match replaces the previous saved match', () => {
    const previousGameId = loadSavedMatch()?.gameId;
    store().startGame(words);
    expect(store().gameId).not.toBe(previousGameId);
    expect(loadSavedMatch()?.gameId).toBe(store().gameId);
  });

  test('continues gameplay when local storage is blocked', () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() {
        throw new Error('Storage access is blocked');
      },
    });

    try {
      expect(loadSavedMatch()).toBeNull();
      expect(() => store().tick()).not.toThrow();
    } finally {
      if (descriptor) {
        Object.defineProperty(globalThis, 'localStorage', descriptor);
      }
    }
  });
});

test('shuffle is a permutation and does not mutate its input', () => {
  const input = [1, 2, 3, 4, 5];
  const out = shuffle(input);
  expect(input).toEqual([1, 2, 3, 4, 5]);
  expect([...out].sort()).toEqual(input);
});

test('isSameRoot catches same-root adjective/noun pairs', async () => {
  const { isSameRoot } = await import('./useGameStore');
  expect(isSameRoot('Deli', 'Deliler')).toBe(true);
  expect(isSameRoot('Stajyer', 'Stajyerler')).toBe(true);
  expect(isSameRoot('Ghostly', 'Ghosts')).toBe(true);
  expect(isSameRoot('Emekli', 'Ninjalar')).toBe(false);
  expect(isSameRoot('Uçan', 'Uçurtmalar')).toBe(false);
});
