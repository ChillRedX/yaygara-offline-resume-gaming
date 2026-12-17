import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { immer } from 'zustand/middleware/immer';
import type { Deck, Team, Word } from '@/types';
import { soundManager } from '@/lib/sound';
import { shuffle } from '@/lib/utils';
import { track } from '@/lib/analytics';
import { sendTelemetry } from '@/lib/telemetry';
export type Language = 'en' | 'tr';
export type GameStatus = 'setup' | 'get-ready' | 'playing' | 'turn-summary' | 'game-over';
export type SetupStep = 'teams' | 'customize' | 'deck' | 'word-count';
export type TurnEndReason = 'time-up' | 'words-exhausted' | null;
export const TEAM_COLORS = [
  '#0189d0', // Blue
  '#cc004c', // Red
  '#6460aa', // Purple
  '#f37021', // Orange
  '#07b24a', // Green
  '#fbb712', // Yellow
];
const DEFAULT_TURN_DURATION = 45;
// Analytics props shared by game events; team names are never sent (players may use real names)
export const gameEventProps = (state: Pick<GameState, 'language' | 'selectedDeck' | 'customDeck' | 'teams' | 'words' | 'turnDuration'>) => {
  const isCustom = !!state.selectedDeck && state.selectedDeck.id === state.customDeck?.id;
  return {
    language: state.language,
    deck_id: isCustom ? 'custom' : state.selectedDeck?.id ?? 'unknown',
    deck_difficulty: state.selectedDeck?.difficulty ?? 'unknown',
    custom_deck: isCustom,
    team_count: state.teams.length,
    word_count: state.words.length,
    turn_duration: state.turnDuration,
  };
};
// True for pairs like "Deli Deliler" or "Ghostly Ghosts": noun starts with the whole adjective or shares its first 5 letters
export const isSameRoot = (adjective: string, noun: string) => {
  const a = adjective.toLocaleLowerCase('tr');
  const n = noun.toLocaleLowerCase('tr');
  let i = 0;
  while (i < a.length && a[i] === n[i]) i++;
  return i === a.length || i >= 5;
};
const randomTeamName = (nameParts: { adjectives: string[], nouns: string[] }, usedNames: Set<string>) => {
  const pick = (list: string[]) => list[Math.floor(Math.random() * list.length)];
  let name = '';
  for (let attempts = 0; attempts < 50; attempts++) {
    const adj = pick(nameParts.adjectives);
    const noun = pick(nameParts.nouns);
    name = `${adj} ${noun}`;
    if (!usedNames.has(name) && !isSameRoot(adj, noun)) break;
  }
  return name;
};
// 1-based position of the winning team in the team list, or 'tie'
const winnerTeam = (teams: Team[]): number | 'tie' => {
  const best = Math.max(...teams.map((t) => t.score));
  const winners = teams.filter((t) => t.score === best);
  return winners.length === 1 ? teams.indexOf(winners[0]) + 1 : 'tie';
};
interface GameState {
  language: Language;
  teams: Team[];
  selectedDeck: Deck | null;
  customDeck: Deck | null;
  selectedWordCount: number | null;
  turnDuration: number;
  gameStatus: GameStatus;
  setupStep: SetupStep;
  round: number;
  currentTeamIndex: number;
  words: Word[];
  unseenWords: Word[];
  guessedWordsThisRound: Word[];
  currentWord: Word | null;
  lastGuessedWord: Word | null;
  lastPassedWord: Word | null;
  wordsGuessedThisTurn: Word[];
  timeLeft: number;
  turnEndReason: TurnEndReason;
  bonusTime: number | null;
  theme: 'light' | 'dark';
  isPaused: false | 'visibility' | 'manual';
  translations: Record<string, any> | null;
  playedDeckProgress: Record<string, 1 | 2 | 3 | 4>;
  gameId: string | null;
  gameStartTime: number | null;
  gameEndTime: number | null;
  activePlaySeconds: number;
  totalPasses: number;
  totalUndos: number;
  setLanguage: (lang: Language) => void;
  setTheme: (theme: 'light' | 'dark') => void;
  setTranslations: (translations: Record<string, any>) => void;
  setTeamCount: (count: number, nameParts: { adjectives: string[], nouns: string[] }) => void;
  updateTeam: (id: number, name: string, color: string) => void;
  regenerateTeamName: (teamId: number, nameParts: { adjectives: string[], nouns: string[] }) => void;
  setSetupStep: (step: SetupStep) => void;
  selectDeck: (deck: Deck) => void;
  setCustomDeck: (deck: Deck) => void;
  setWordCount: (count: number) => void;
  setTurnDuration: (duration: number) => void;
  startGame: (words: Word[]) => void;
  startTurn: () => void;
  endTurn: () => void;
  proceedToNextTurn: () => void;
  handleCorrect: () => void;
  handlePass: () => void;
  undoLastAction: () => void;
  tick: () => void;
  setIsPaused: (paused: false | 'visibility' | 'manual') => void;
  resetSetup: () => void;
  resetGame: () => void;
  setDeckPlayedStatus: (deckId: string, played: boolean) => void;
  resumeSavedMatch: () => boolean;
}
type SavedMatch = Pick<GameState,
  | 'language'
  | 'teams'
  | 'selectedDeck'
  | 'customDeck'
  | 'selectedWordCount'
  | 'turnDuration'
  | 'gameStatus'
  | 'round'
  | 'currentTeamIndex'
  | 'words'
  | 'unseenWords'
  | 'guessedWordsThisRound'
  | 'currentWord'
  | 'lastGuessedWord'
  | 'lastPassedWord'
  | 'wordsGuessedThisTurn'
  | 'timeLeft'
  | 'turnEndReason'
  | 'bonusTime'
  | 'isPaused'
  | 'playedDeckProgress'
  | 'gameId'
  | 'gameStartTime'
  | 'activePlaySeconds'
  | 'totalPasses'
  | 'totalUndos'
>;
const SAVED_MATCH_KEY = 'yaygara-saved-match';
const ACTIVE_GAME_STATUSES: GameStatus[] = ['get-ready', 'playing', 'turn-summary'];
const getLocalStorage = (): Storage | undefined => {
  try {
    if (typeof localStorage === 'undefined') return undefined;
    return localStorage;
  } catch (error) {
    console.warn('Local storage is unavailable.', error);
    return undefined;
  }
};
const safeStorage = {
  getItem: (key: string): string | null => {
    try {
      return getLocalStorage()?.getItem(key) ?? null;
    } catch (error) {
      console.warn('Could not read from local storage.', error);
      return null;
    }
  },
  setItem: (key: string, value: string): void => {
    try {
      getLocalStorage()?.setItem(key, value);
    } catch (error) {
      console.warn('Could not write to local storage.', error);
    }
  },
  removeItem: (key: string): void => {
    try {
      getLocalStorage()?.removeItem(key);
    } catch (error) {
      console.warn('Could not remove from local storage.', error);
    }
  },
};
const clearSavedMatch = () => {
  safeStorage.removeItem(SAVED_MATCH_KEY);
};
export const loadSavedMatch = (): SavedMatch | null => {
  const serializedMatch = safeStorage.getItem(SAVED_MATCH_KEY);
  if (!serializedMatch) return null;
  try {
    const savedMatch: unknown = JSON.parse(serializedMatch);
    if (
      typeof savedMatch === 'object' &&
      savedMatch !== null &&
      'gameId' in savedMatch &&
      typeof savedMatch.gameId === 'string' &&
      'gameStatus' in savedMatch &&
      ACTIVE_GAME_STATUSES.includes(savedMatch.gameStatus as GameStatus) &&
      'teams' in savedMatch &&
      Array.isArray(savedMatch.teams) &&
      savedMatch.teams.length > 0 &&
      'words' in savedMatch &&
      Array.isArray(savedMatch.words)
    ) {
      return savedMatch as SavedMatch;
    }
    console.error('Saved match data is invalid.');
  } catch (error) {
    console.error('Could not read saved match data.', error);
  }
  return null;
};
const saveMatch = (state: GameState) => {
  if (
    state.gameId &&
    ACTIVE_GAME_STATUSES.includes(state.gameStatus) &&
    state.teams.length > 0 &&
    state.words.length > 0
  ) {
    const savedMatch: SavedMatch = {
      language: state.language,
      teams: state.teams,
      selectedDeck: state.selectedDeck
        ? {
            id: state.selectedDeck.id,
            name: state.selectedDeck.name,
            language: state.selectedDeck.language,
            difficulty: state.selectedDeck.difficulty,
          }
        : null,
      customDeck: state.customDeck
        ? {
            id: state.customDeck.id,
            name: state.customDeck.name,
            language: state.customDeck.language,
            difficulty: state.customDeck.difficulty,
          }
        : null,
      selectedWordCount: state.selectedWordCount,
      turnDuration: state.turnDuration,
      gameStatus: state.gameStatus,
      round: state.round,
      currentTeamIndex: state.currentTeamIndex,
      words: state.words,
      unseenWords: state.unseenWords,
      guessedWordsThisRound: state.guessedWordsThisRound,
      currentWord: state.currentWord,
      lastGuessedWord: state.lastGuessedWord,
      lastPassedWord: state.lastPassedWord,
      wordsGuessedThisTurn: state.wordsGuessedThisTurn,
      timeLeft: state.timeLeft,
      turnEndReason: state.turnEndReason,
      bonusTime: state.bonusTime,
      isPaused: state.isPaused,
      playedDeckProgress: state.playedDeckProgress,
      gameId: state.gameId,
      gameStartTime: state.gameStartTime,
      activePlaySeconds: state.activePlaySeconds,
      totalPasses: state.totalPasses,
      totalUndos: state.totalUndos,
    };
    safeStorage.setItem(SAVED_MATCH_KEY, JSON.stringify(savedMatch));
  }
};
export const useGameStore = create<GameState>()(
  persist(
    immer((set, get) => ({
      language: (typeof window !== 'undefined' && navigator.language.startsWith('tr')) ? 'tr' : 'en',
      teams: [],
      selectedDeck: null,
      customDeck: null,
      selectedWordCount: null,
      turnDuration: DEFAULT_TURN_DURATION,
      gameStatus: 'setup',
      setupStep: 'teams',
      round: 1,
      currentTeamIndex: 0,
      words: [],
      unseenWords: [],
      guessedWordsThisRound: [],
      currentWord: null,
      lastGuessedWord: null,
      lastPassedWord: null,
      wordsGuessedThisTurn: [],
      timeLeft: DEFAULT_TURN_DURATION,
      turnEndReason: null,
      bonusTime: null,
      theme: typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
      isPaused: false,
      translations: null,
      playedDeckProgress: {},
      gameId: null,
      gameStartTime: null,
      gameEndTime: null,
      activePlaySeconds: 0,
      totalPasses: 0,
      totalUndos: 0,
      setLanguage: (lang) => set({ language: lang, setupStep: 'teams', teams: [], selectedDeck: null, customDeck: null, selectedWordCount: null }),
      setTheme: (theme) => set({ theme }),
      setTranslations: (translations) => set({ translations }),
      setTeamCount: (count, nameParts) => {
        set((state) => {
          const usedNames = new Set<string>();
          state.teams = Array.from({ length: count }, (_, i) => {
            const name = randomTeamName(nameParts, usedNames);
            usedNames.add(name);
            return {
              id: i,
              name,
              color: TEAM_COLORS[i % TEAM_COLORS.length],
              score: 0,
              isNameCustomized: false,
            };
          });
          state.setupStep = 'customize';
        });
      },
      updateTeam: (id, name, color) => {
        set((state) => {
          const team = state.teams.find((t) => t.id === id);
          if (team) {
            if (team.name !== name) {
              team.isNameCustomized = true;
            }
            team.name = name;
            team.color = color;
          }
        });
      },
      regenerateTeamName: (teamId, nameParts) => {
        set((state) => {
          const teamToUpdate = state.teams.find((t) => t.id === teamId);
          if (teamToUpdate) {
            const usedNames = new Set(state.teams.filter(t => t.id !== teamId).map((t) => t.name));
            teamToUpdate.name = randomTeamName(nameParts, usedNames);
            teamToUpdate.isNameCustomized = true;
            soundManager.playPop();
          }
        });
      },
      setSetupStep: (step) => set({ setupStep: step }),
      selectDeck: (deck) => set({ selectedDeck: deck }),
      setCustomDeck: (deck) => {
        set({ customDeck: deck, selectedDeck: deck });
      },
      setWordCount: (count) => set({ selectedWordCount: count }),
      setTurnDuration: (duration) => set({ turnDuration: duration }),
      startGame: (words) => {
        clearSavedMatch();
        set((state) => {
          const count = state.selectedWordCount ?? words.length;
          const gameWords = shuffle(words).slice(0, count);
          state.gameStatus = 'get-ready';
          state.words = gameWords;
          state.unseenWords = shuffle(gameWords);
          state.guessedWordsThisRound = [];
          state.currentTeamIndex = 0;
          state.round = 1;
          state.bonusTime = null;
          state.teams.forEach(t => t.score = 0);
          state.lastGuessedWord = null;
          state.lastPassedWord = null;
          state.isPaused = false;
          state.gameId = `ygr-${crypto.randomUUID()}`;
          state.gameStartTime = Date.now();
          state.gameEndTime = null;
          state.activePlaySeconds = 0;
          state.totalPasses = 0;
          state.totalUndos = 0;
          if (state.selectedDeck) {
            const currentProgress = state.playedDeckProgress[state.selectedDeck.id];
            state.playedDeckProgress[state.selectedDeck.id] = Math.max(currentProgress || 0, 1) as 1 | 2 | 3 | 4;
          }
        });
        track('game_start', gameEventProps(get()));
      },
      startTurn: () => {
        set((state) => {
          state.gameStatus = 'playing';
          state.timeLeft = state.bonusTime ?? state.turnDuration;
          state.bonusTime = null;
          state.lastGuessedWord = null;
          state.lastPassedWord = null;
          state.wordsGuessedThisTurn = [];
          state.turnEndReason = null;
          if (state.unseenWords.length > 0) {
            state.currentWord = state.unseenWords.pop()!;
          } else {
            state.currentWord = null;
          }
          state.isPaused = false;
        });
      },
      endTurn: () => {
        set((state) => {
          if (state.currentWord) {
            const expiredWord = state.currentWord;
            const insertIndex = Math.floor(Math.random() * (state.unseenWords.length + 1));
            state.unseenWords.splice(insertIndex, 0, expiredWord);
            state.currentWord = null;
          }
          state.gameStatus = 'turn-summary';
          state.turnEndReason = 'time-up';
          state.lastGuessedWord = null;
          state.lastPassedWord = null;
          soundManager.playTimeUp();
        });
      },
      proceedToNextTurn: () => {
        const wasOver = get().gameStatus === 'game-over';
        set((state) => {
          const { teams, round, unseenWords, words, currentTeamIndex } = state;
          const nextTeamIndex = (currentTeamIndex + 1) % teams.length;
          state.lastGuessedWord = null;
          state.lastPassedWord = null;
          if (unseenWords.length === 0) {
            if (round === 3) {
              state.gameStatus = 'game-over';
              state.gameEndTime = Date.now();
              if (state.selectedDeck) {
                state.playedDeckProgress[state.selectedDeck.id] = 4;
              }
              soundManager.playGameOver();
              return;
            }
            // If it's a bonus turn, we stay with the same team
            if (state.bonusTime === null) {
              state.currentTeamIndex = nextTeamIndex;
            }
            state.round += 1;
            if (state.selectedDeck) {
              const currentProgress = state.playedDeckProgress[state.selectedDeck.id];
              state.playedDeckProgress[state.selectedDeck.id] = Math.max(currentProgress || 0, state.round) as 1 | 2 | 3 | 4;
            }
            state.guessedWordsThisRound = [];
            state.unseenWords = shuffle(words);
            state.gameStatus = 'get-ready';
          } else {
            state.currentTeamIndex = nextTeamIndex;
            state.gameStatus = 'get-ready';
          }
          state.isPaused = false;
        });
        const state = get();
        if (!wasOver && state.gameStatus === 'game-over') {
          sendTelemetry(state);
          track('game_complete', {
            ...gameEventProps(state),
            winner_team: winnerTeam(state.teams),
            duration_min: Math.max(1, Math.round((state.gameEndTime! - state.gameStartTime!) / 60000)),
          });
        }
      },
      handleCorrect: () => {
        set((state) => {
          if (state.currentWord) {
            const team = state.teams[state.currentTeamIndex];
            team.score += state.currentWord.difficulty;
            state.wordsGuessedThisTurn.push(state.currentWord);
            state.guessedWordsThisRound.push(state.currentWord);
            state.lastGuessedWord = state.currentWord;
            state.lastPassedWord = null;
            soundManager.playCorrect();
          }
          if (state.unseenWords.length > 0) {
            state.currentWord = state.unseenWords.pop()!;
          } else {
            state.currentWord = null;
            state.lastGuessedWord = null;
            state.lastPassedWord = null;
            if (state.timeLeft > 3 && state.round < 3) {
              state.bonusTime = state.timeLeft;
              state.gameStatus = 'turn-summary';
              state.turnEndReason = 'words-exhausted';
              soundManager.playTimeUp();
            } else {
              state.gameStatus = 'turn-summary';
              state.turnEndReason = 'words-exhausted';
              soundManager.playTimeUp();
            }
          }
        });
      },
      handlePass: () => {
        set((state) => {
          if (state.currentWord && state.unseenWords.length > 0) {
            const passedWord = state.currentWord;
            state.lastPassedWord = passedWord;
            state.lastGuessedWord = null;
            state.currentWord = state.unseenWords.pop()!;
            const insertIndex = Math.floor(Math.random() * Math.ceil(state.unseenWords.length / 2));
            state.unseenWords.splice(insertIndex, 0, passedWord);
            state.totalPasses += 1;
            soundManager.playPass();
          }
        });
      },
      undoLastAction: () => {
        set((state) => {
          if (!state.lastGuessedWord && !state.lastPassedWord) return;
          if (state.lastGuessedWord) {
            const team = state.teams[state.currentTeamIndex];
            team.score -= state.lastGuessedWord.difficulty;
            state.wordsGuessedThisTurn.pop();
            state.guessedWordsThisRound = state.guessedWordsThisRound.filter(
              (word) => word.term !== state.lastGuessedWord!.term
            );
            if (state.currentWord) {
              state.unseenWords.push(state.currentWord);
            }
            state.currentWord = state.lastGuessedWord;
            state.lastGuessedWord = null;
          } else if (state.lastPassedWord) {
            const wordToRestoreAsCurrent = state.lastPassedWord;
            const wordToReturnToDeck = state.currentWord;
            state.unseenWords = state.unseenWords.filter(
              (word) => word.term !== wordToRestoreAsCurrent.term
            );
            if (wordToReturnToDeck) {
              state.unseenWords.push(wordToReturnToDeck);
            }
            state.currentWord = wordToRestoreAsCurrent;
            state.lastPassedWord = null;
          }
          state.totalUndos += 1;
          soundManager.playUndo();
        });
      },
      tick: () => {
        set((state) => {
          if (state.gameStatus === 'playing' && !state.isPaused) {
            state.activePlaySeconds += 1;
            state.timeLeft -= 1;
            if (state.timeLeft <= 5 && state.timeLeft > 0) {
              soundManager.playTick();
            }
          }
        });
      },
      setIsPaused: (paused) => set({ isPaused: paused }),
      resetSetup: () => {
        set({
          teams: [],
          selectedDeck: null,
          customDeck: null,
          gameStatus: 'setup',
          setupStep: 'teams',
          selectedWordCount: null,
          turnDuration: DEFAULT_TURN_DURATION,
          gameId: null,
          gameStartTime: null,
          gameEndTime: null,
          activePlaySeconds: 0,
          totalPasses: 0,
          totalUndos: 0,
        });
      },
      resetGame: () => {
        set({
          teams: [],
          selectedDeck: null,
          customDeck: null,
          gameStatus: 'setup',
          setupStep: 'teams',
          round: 1,
          currentTeamIndex: 0,
          words: [],
          unseenWords: [],
          guessedWordsThisRound: [],
          currentWord: null,
          lastGuessedWord: null,
          lastPassedWord: null,
          wordsGuessedThisTurn: [],
          timeLeft: DEFAULT_TURN_DURATION,
          turnEndReason: null,
          bonusTime: null,
          selectedWordCount: null,
          turnDuration: DEFAULT_TURN_DURATION,
          gameId: null,
          gameStartTime: null,
          gameEndTime: null,
          activePlaySeconds: 0,
          totalPasses: 0,
          totalUndos: 0,
        });
      },
      setDeckPlayedStatus: (deckId, played) => {
        set((state) => {
          if (played) {
            state.playedDeckProgress[deckId] = 4;
          } else {
            delete state.playedDeckProgress[deckId];
          }
        });
      },
      resumeSavedMatch: () => {
        const savedMatch = loadSavedMatch();
        if (!savedMatch) return false;
        set((state) => {
          Object.assign(state, savedMatch);
        });
        return true;
      },
    })),
    {
      name: 'yaygara-storage',
      storage: createJSONStorage(() => safeStorage),
      partialize: (state) => {
        const { translations, ...rest } = state;
        return rest;
      },
    }
  )
);
useGameStore.subscribe((state) => {
  if (state.gameStatus === 'game-over') {
    clearSavedMatch();
  } else {
    saveMatch(state);
  }
});
export const saveCurrentMatch = () => saveMatch(useGameStore.getState());