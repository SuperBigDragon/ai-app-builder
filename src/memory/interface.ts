import type { Checkpoint, EpisodeMemory, ErrorFix } from './types';

export interface MemoryService {
  createCheckpoint(description: string, projectPath: string): Promise<Checkpoint>;
  getLatestCheckpoint(): Checkpoint | null;
  restoreCheckpoint(checkpointId: string): Promise<void>;
  isContextBroken(): boolean;
  saveEpisode(episode: EpisodeMemory): Promise<void>;
  recordDecision(decision: string): void;
  getWorkingMemory(): string;
  saveErrorFix(pattern: string, fix: string): Promise<void>;
  findErrorFix(errorMsg: string): ErrorFix | null;
}
