import * as fs from 'fs-extra';
import * as path from 'path';
import * as crypto from 'crypto';
import { v4 as uuidv4 } from 'uuid';

// =========== 类型定义 ===========

interface Checkpoint {
  id: string;
  timestamp: string;
  description: string;
  files: FileSnapshot[];
  contextSummary: string;
  projectPath: string;
}

interface FileSnapshot {
  path: string;      // 相对于 projectPath 的路径
  hash: string;      // 文件内容的 MD5 摘要
  size: number;      // 文件大小（字节）
}

interface EpisodeMemory {
  id: string;
  taskId: string;
  decisions: string[];
  checkpoints: string[];   // checkpoint ids
  createdAt: string;
  status: 'active' | 'completed';
}

interface LongTermMemory {
  projectTemplates: Record<string, unknown>;
  errorFixPatterns: ErrorFix[];
  userPreferences: Record<string, unknown>;
}

interface ErrorFix {
  errorPattern: string;    // 错误关键词/正则
  fixStrategy: string;     // 修复方案描述
  successCount: number;    // 成功使用次数
}

// =========== 内存数据库接口 ===========

interface MemoryDB {
  checkpoints: Record<string, Checkpoint>;
  episodes: Record<string, EpisodeMemory>;
  longTerm: LongTermMemory;
  workingMemory: string[];   // 当前任务中的关键决策列表
}

// =========== MemoryManager 实现 ===========

export class MemoryManager {
  private dbPath: string;
  private checkpointsDir: string;
  private episodesDir: string;
  private longTermDir: string;
  private longTermFile: string;

  // 内存中缓存，避免频繁读盘
  private checkpointsCache: Record<string, Checkpoint> = {};
  private episodesCache: Record<string, EpisodeMemory> = {};
  private longTermCache: LongTermMemory;
  private workingMemory: string[] = [];

  constructor(dbPath: string) {
    this.dbPath = dbPath;
    this.checkpointsDir = path.join(dbPath, 'checkpoints');
    this.episodesDir = path.join(dbPath, 'episodes');
    this.longTermDir = path.join(dbPath, 'long-term');
    this.longTermFile = path.join(this.longTermDir, 'memory.json');

    // 初始化默认长期记忆结构
    this.longTermCache = {
      projectTemplates: {},
      errorFixPatterns: [],
      userPreferences: {},
    };

    // 同步初始化：确保目录存在并加载已有数据
    this.initSync();
  }

  // ------ 初始化 ------

  /** 同步初始化目录和缓存 */
  private initSync(): void {
    fs.ensureDirSync(this.checkpointsDir);
    fs.ensureDirSync(this.episodesDir);
    fs.ensureDirSync(this.longTermDir);

    // 加载所有已有 checkpoint
    const cpFiles = fs.readdirSync(this.checkpointsDir).filter(f => f.endsWith('.json'));
    for (const file of cpFiles) {
      try {
        const cp: Checkpoint = fs.readJsonSync(path.join(this.checkpointsDir, file));
        this.checkpointsCache[cp.id] = cp;
      } catch {
        // 跳过损坏的文件
      }
    }

    // 加载所有已有 episode
    const epFiles = fs.readdirSync(this.episodesDir).filter(f => f.endsWith('.json'));
    for (const file of epFiles) {
      try {
        const ep: EpisodeMemory = fs.readJsonSync(path.join(this.episodesDir, file));
        this.episodesCache[ep.id] = ep;
      } catch {
        // 跳过损坏的文件
      }
    }

    // 加载长期记忆
    if (fs.existsSync(this.longTermFile)) {
      try {
        this.longTermCache = fs.readJsonSync(this.longTermFile);
      } catch {
        // 文件损坏则使用默认值
      }
    }
  }

  // ------ Checkpoint 管理 ------

  /**
   * 创建检查点：遍历项目文件，计算每个文件的 hash 摘要并保存
   */
  async createCheckpoint(description: string, projectPath: string): Promise<Checkpoint> {
    const files = await this.snapshotProjectFiles(projectPath);

    const checkpoint: Checkpoint = {
      id: uuidv4(),
      timestamp: new Date().toISOString(),
      description,
      files,
      contextSummary: this.getWorkingMemory(),
      projectPath,
    };

    // 写入磁盘
    const cpFile = path.join(this.checkpointsDir, `${checkpoint.id}.json`);
    await fs.writeJson(cpFile, checkpoint, { spaces: 2 });

    // 更新缓存
    this.checkpointsCache[checkpoint.id] = checkpoint;

    return checkpoint;
  }

  /**
   * 遍历项目目录，收集所有文件的快照（排除 node_modules、.git 等）
   */
  private async snapshotProjectFiles(projectPath: string): Promise<FileSnapshot[]> {
    const snapshots: FileSnapshot[] = [];
    const ignoreDirs = new Set(['node_modules', '.git', 'dist', '.next', 'build', '__pycache__']);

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
        } else if (entry.isFile()) {
          try {
            const content = await fs.readFile(fullPath);
            const hash = crypto.createHash('md5').update(content).digest('hex');
            snapshots.push({
              path: path.relative(projectPath, fullPath),
              hash,
              size: content.length,
            });
          } catch {
            // 跳过无法读取的文件（如二进制大文件或权限问题）
          }
        }
      }
    };

    if (await fs.pathExists(projectPath)) {
      await walk(projectPath);
    }

    return snapshots;
  }

  /**
   * 获取最新的 checkpoint（按时间戳排序）
   */
  getLatestCheckpoint(): Checkpoint | null {
    const all = Object.values(this.checkpointsCache);
    if (all.length === 0) return null;

    // 按时间戳降序排列，返回最新的
    all.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
    return all[0];
  }

  /**
   * 恢复检查点：将检查点中记录的文件内容恢复（此处仅做结构验证和日志，
   * 真实恢复需配合文件内容存储，当前实现记录恢复意图）
   */
  async restoreCheckpoint(checkpointId: string): Promise<void> {
    const checkpoint = this.checkpointsCache[checkpointId];
    if (!checkpoint) {
      throw new Error(`检查点不存在: ${checkpointId}`);
    }

    // 验证项目路径存在
    const projectExists = await fs.pathExists(checkpoint.projectPath);
    if (!projectExists) {
      throw new Error(`项目路径不存在: ${checkpoint.projectPath}`);
    }

    // 记录恢复动作到工作记忆
    this.workingMemory.push(
      `[${new Date().toISOString()}] 恢复检查点 ${checkpointId}: ${checkpoint.description}`
    );

    // 检查当前文件与快照的差异
    const currentSnapshots = await this.snapshotProjectFiles(checkpoint.projectPath);
    const currentMap = new Map(currentSnapshots.map(s => [s.path, s]));

    const missingFiles: string[] = [];
    const changedFiles: string[] = [];

    for (const snap of checkpoint.files) {
      const current = currentMap.get(snap.path);
      if (!current) {
        missingFiles.push(snap.path);
      } else if (current.hash !== snap.hash) {
        changedFiles.push(snap.path);
      }
    }

    if (missingFiles.length > 0 || changedFiles.length > 0) {
      const summary = [
        `恢复检查点差异报告 (id=${checkpointId}):`,
        missingFiles.length > 0 ? `  缺失文件 (${missingFiles.length}): ${missingFiles.slice(0, 5).join(', ')}` : '',
        changedFiles.length > 0 ? `  已修改文件 (${changedFiles.length}): ${changedFiles.slice(0, 5).join(', ')}` : '',
      ].filter(Boolean).join('\n');

      this.workingMemory.push(summary);
    }
  }

  /**
   * 检测上下文是否断裂：通过检查最新检查点的关键文件是否存在
   */
  isContextBroken(): boolean {
    const latest = this.getLatestCheckpoint();
    if (!latest) {
      // 没有检查点，视为全新开始（不算断裂）
      return false;
    }

    // 如果检查点记录了文件，则验证核心文件（package.json、tsconfig.json 等）是否存在
    const coreFiles = ['package.json', 'tsconfig.json', 'src/index.ts', 'src/main.ts'];
    const snapshotPaths = new Set(latest.files.map(f => f.path));

    // 找出检查点中存在的核心文件
    const expectedCoreFiles = coreFiles.filter(f => snapshotPaths.has(f));
    if (expectedCoreFiles.length === 0) return false;

    // 同步检查这些文件是否仍然存在于磁盘
    for (const relPath of expectedCoreFiles) {
      const absPath = path.join(latest.projectPath, relPath);
      if (!fs.existsSync(absPath)) {
        return true;  // 有核心文件缺失，上下文断裂
      }
    }

    return false;
  }

  // ------ Episode 管理 ------

  /**
   * 保存一个 episode（任务记忆片段）到磁盘
   */
  async saveEpisode(episode: EpisodeMemory): Promise<void> {
    const epFile = path.join(this.episodesDir, `${episode.id}.json`);
    await fs.writeJson(epFile, episode, { spaces: 2 });
    this.episodesCache[episode.id] = episode;
  }

  // ------ 工作记忆 ------

  /**
   * 记录关键决策到工作记忆（内存中保存，随检查点一起持久化）
   */
  recordDecision(decision: string): void {
    const entry = `[${new Date().toISOString()}] ${decision}`;
    this.workingMemory.push(entry);

    // 保持工作记忆不超过 100 条，防止内存膨胀
    if (this.workingMemory.length > 100) {
      this.workingMemory = this.workingMemory.slice(-100);
    }
  }

  /**
   * 获取当前工作记忆摘要（最近 20 条决策）
   */
  getWorkingMemory(): string {
    if (this.workingMemory.length === 0) {
      return '（暂无工作记忆）';
    }
    const recent = this.workingMemory.slice(-20);
    return recent.join('\n');
  }

  // ------ 长期记忆 ------

  /**
   * 保存错误修复模式到长期记忆
   */
  async saveErrorFix(pattern: string, fix: string): Promise<void> {
    const existing = this.longTermCache.errorFixPatterns.find(
      ef => ef.errorPattern === pattern
    );

    if (existing) {
      // 已有相同模式，增加成功计数
      existing.successCount += 1;
    } else {
      // 新增错误修复模式
      this.longTermCache.errorFixPatterns.push({
        errorPattern: pattern,
        fixStrategy: fix,
        successCount: 1,
      });
    }

    // 按成功次数降序排列，常用的排在前面
    this.longTermCache.errorFixPatterns.sort((a, b) => b.successCount - a.successCount);

    // 持久化到磁盘
    await fs.writeJson(this.longTermFile, this.longTermCache, { spaces: 2 });
  }

  /**
   * 从长期记忆查找类似错误的修复方案
   * 使用简单的关键词匹配策略
   */
  findErrorFix(errorMsg: string): ErrorFix | null {
    const lowerError = errorMsg.toLowerCase();

    let bestMatch: ErrorFix | null = null;
    let bestScore = 0;

    for (const ef of this.longTermCache.errorFixPatterns) {
      // 将错误模式按空格拆分为关键词，统计匹配数
      const keywords = ef.errorPattern.toLowerCase().split(/\s+/);
      let score = 0;
      for (const kw of keywords) {
        if (kw.length > 2 && lowerError.includes(kw)) {
          score += 1;
        }
      }

      // 权重：匹配分数 * 成功次数
      const weightedScore = score * Math.log1p(ef.successCount);
      if (weightedScore > bestScore) {
        bestScore = weightedScore;
        bestMatch = ef;
      }
    }

    // 至少有一个关键词匹配才返回结果
    return bestScore > 0 ? bestMatch : null;
  }
}
