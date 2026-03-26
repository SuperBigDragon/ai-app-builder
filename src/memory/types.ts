export interface FileSnapshot {
  path: string;
  hash: string;
  size: number;
}

export interface Checkpoint {
  id: string;
  timestamp: string;
  description: string;
  files: FileSnapshot[];
  contextSummary: string;
  projectPath: string;
}

export interface EpisodeMemory {
  id: string;
  taskId: string;
  decisions: string[];
  checkpoints: string[];
  createdAt: string;
  status: 'active' | 'completed';
}

export interface ErrorFix {
  errorPattern: string;
  fixStrategy: string;
  successCount: number;
}

export interface LongTermMemory {
  projectTemplates: Record<string, unknown>;
  errorFixPatterns: ErrorFix[];
  userPreferences: Record<string, unknown>;
}
