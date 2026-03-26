import * as crypto from 'crypto';
import * as fs from 'fs-extra';
import * as path from 'path';
import { v4 as uuidv4 } from 'uuid';

import type {
  Checkpoint,
  EpisodeMemory,
  ErrorFix,
  FileSnapshot,
  LongTermMemory,
} from './types';
import type { MemoryService } from './interface';

export class FileMemoryService implements MemoryService {
  private checkpointsDir: string;
  private episodesDir: string;
  private longTermDir: string;
  private longTermFile: string;

  private checkpointsCache: Record<string, Checkpoint> = {};
  private episodesCache: Record<string, EpisodeMemory> = {};
  private longTermCache: LongTermMemory;
  private workingMemory: string[] = [];

  constructor(private dbPath: string) {
    this.checkpointsDir = path.join(dbPath, 'checkpoints');
    this.episodesDir = path.join(dbPath, 'episodes');
    this.longTermDir = path.join(dbPath, 'long-term');
    this.longTermFile = path.join(this.longTermDir, 'memory.json');

    this.longTermCache = {
      projectTemplates: {},
      errorFixPatterns: [],
      userPreferences: {},
    };

    this.initSync();
  }

  private initSync(): void {
    fs.ensureDirSync(this.checkpointsDir);
    fs.ensureDirSync(this.episodesDir);
    fs.ensureDirSync(this.longTermDir);

    const checkpointFiles = fs
      .readdirSync(this.checkpointsDir)
      .filter((file) => file.endsWith('.json'));

    for (const file of checkpointFiles) {
      try {
        const checkpoint = fs.readJsonSync(
          path.join(this.checkpointsDir, file)
        ) as Checkpoint;
        this.checkpointsCache[checkpoint.id] = checkpoint;
      } catch {
        // Skip corrupted checkpoint files.
      }
    }

    const episodeFiles = fs
      .readdirSync(this.episodesDir)
      .filter((file) => file.endsWith('.json'));

    for (const file of episodeFiles) {
      try {
        const episode = fs.readJsonSync(
          path.join(this.episodesDir, file)
        ) as EpisodeMemory;
        this.episodesCache[episode.id] = episode;
      } catch {
        // Skip corrupted episode files.
      }
    }

    if (fs.existsSync(this.longTermFile)) {
      try {
        this.longTermCache = fs.readJsonSync(this.longTermFile) as LongTermMemory;
      } catch {
        // Fall back to the default in-memory structure.
      }
    }
  }

  async createCheckpoint(
    description: string,
    projectPath: string
  ): Promise<Checkpoint> {
    const files = await this.snapshotProjectFiles(projectPath);

    const checkpoint: Checkpoint = {
      id: uuidv4(),
      timestamp: new Date().toISOString(),
      description,
      files,
      contextSummary: this.getWorkingMemory(),
      projectPath,
    };

    const checkpointFile = path.join(this.checkpointsDir, `${checkpoint.id}.json`);
    await fs.writeJson(checkpointFile, checkpoint, { spaces: 2 });
    this.checkpointsCache[checkpoint.id] = checkpoint;

    return checkpoint;
  }

  private async snapshotProjectFiles(projectPath: string): Promise<FileSnapshot[]> {
    const snapshots: FileSnapshot[] = [];
    const ignoreDirs = new Set([
      'node_modules',
      '.git',
      'dist',
      '.next',
      'build',
      '__pycache__',
    ]);

    const walk = async (dir: string): Promise<void> => {
      let entries: fs.Dirent[];
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }

      for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);

        if (entry.isDirectory()) {
          if (!ignoreDirs.has(entry.name)) {
            await walk(fullPath);
          }
          continue;
        }

        if (!entry.isFile()) {
          continue;
        }

        try {
          const content = await fs.readFile(fullPath);
          const hash = crypto.createHash('md5').update(content).digest('hex');
          snapshots.push({
            path: path.relative(projectPath, fullPath),
            hash,
            size: content.length,
          });
        } catch {
          // Skip unreadable files.
        }
      }
    };

    if (await fs.pathExists(projectPath)) {
      await walk(projectPath);
    }

    return snapshots;
  }

  getLatestCheckpoint(): Checkpoint | null {
    const checkpoints = Object.values(this.checkpointsCache);
    if (checkpoints.length === 0) {
      return null;
    }

    checkpoints.sort(
      (left, right) =>
        new Date(right.timestamp).getTime() - new Date(left.timestamp).getTime()
    );

    return checkpoints[0];
  }

  async restoreCheckpoint(checkpointId: string): Promise<void> {
    const checkpoint = this.checkpointsCache[checkpointId];
    if (!checkpoint) {
      throw new Error(`检查点不存在: ${checkpointId}`);
    }

    const projectExists = await fs.pathExists(checkpoint.projectPath);
    if (!projectExists) {
      throw new Error(`项目路径不存在: ${checkpoint.projectPath}`);
    }

    this.workingMemory.push(
      `[${new Date().toISOString()}] 恢复检查点 ${checkpointId}: ${checkpoint.description}`
    );

    const currentSnapshots = await this.snapshotProjectFiles(checkpoint.projectPath);
    const currentMap = new Map(currentSnapshots.map((snapshot) => [snapshot.path, snapshot]));

    const missingFiles: string[] = [];
    const changedFiles: string[] = [];

    for (const snapshot of checkpoint.files) {
      const current = currentMap.get(snapshot.path);
      if (!current) {
        missingFiles.push(snapshot.path);
      } else if (current.hash !== snapshot.hash) {
        changedFiles.push(snapshot.path);
      }
    }

    if (missingFiles.length === 0 && changedFiles.length === 0) {
      return;
    }

    const summary = [
      `恢复检查点差异报告 (id=${checkpointId}):`,
      missingFiles.length > 0
        ? `  缺失文件 (${missingFiles.length}): ${missingFiles.slice(0, 5).join(', ')}`
        : '',
      changedFiles.length > 0
        ? `  已修改文件 (${changedFiles.length}): ${changedFiles.slice(0, 5).join(', ')}`
        : '',
    ]
      .filter(Boolean)
      .join('\n');

    this.workingMemory.push(summary);
  }

  isContextBroken(): boolean {
    const latest = this.getLatestCheckpoint();
    if (!latest) {
      return false;
    }

    const coreFiles = ['package.json', 'tsconfig.json', 'src/index.ts', 'src/main.ts'];
    const snapshotPaths = new Set(latest.files.map((file) => file.path));
    const expectedCoreFiles = coreFiles.filter((file) => snapshotPaths.has(file));

    for (const relativePath of expectedCoreFiles) {
      const absolutePath = path.join(latest.projectPath, relativePath);
      if (!fs.existsSync(absolutePath)) {
        return true;
      }
    }

    return false;
  }

  async saveEpisode(episode: EpisodeMemory): Promise<void> {
    const episodeFile = path.join(this.episodesDir, `${episode.id}.json`);
    await fs.writeJson(episodeFile, episode, { spaces: 2 });
    this.episodesCache[episode.id] = episode;
  }

  recordDecision(decision: string): void {
    const entry = `[${new Date().toISOString()}] ${decision}`;
    this.workingMemory.push(entry);

    if (this.workingMemory.length > 100) {
      this.workingMemory = this.workingMemory.slice(-100);
    }
  }

  getWorkingMemory(): string {
    if (this.workingMemory.length === 0) {
      return '（暂无工作记忆）';
    }

    return this.workingMemory.slice(-20).join('\n');
  }

  async saveErrorFix(pattern: string, fix: string): Promise<void> {
    const existing = this.longTermCache.errorFixPatterns.find(
      (errorFix) => errorFix.errorPattern === pattern
    );

    if (existing) {
      existing.successCount += 1;
    } else {
      this.longTermCache.errorFixPatterns.push({
        errorPattern: pattern,
        fixStrategy: fix,
        successCount: 1,
      });
    }

    this.longTermCache.errorFixPatterns.sort(
      (left, right) => right.successCount - left.successCount
    );

    await fs.writeJson(this.longTermFile, this.longTermCache, { spaces: 2 });
  }

  findErrorFix(errorMsg: string): ErrorFix | null {
    const lowerError = errorMsg.toLowerCase();

    let bestMatch: ErrorFix | null = null;
    let bestScore = 0;

    for (const errorFix of this.longTermCache.errorFixPatterns) {
      const keywords = errorFix.errorPattern.toLowerCase().split(/\s+/);
      let score = 0;

      for (const keyword of keywords) {
        if (keyword.length > 2 && lowerError.includes(keyword)) {
          score += 1;
        }
      }

      const weightedScore = score * Math.log1p(errorFix.successCount);
      if (weightedScore > bestScore) {
        bestScore = weightedScore;
        bestMatch = errorFix;
      }
    }

    return bestScore > 0 ? bestMatch : null;
  }
}
