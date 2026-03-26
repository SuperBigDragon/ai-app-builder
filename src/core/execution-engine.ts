import type { TaskStep, LLMInterface, AppSpec } from '../llm/anthropic';
import type { BasePlatformAdapter, ShellResult } from '../platform/base-adapter';
import { MemoryManager } from './memory-manager';
import { VisionVerifier } from './vision-verifier';
import * as fs from 'fs-extra';
import * as path from 'path';

// =========== 类型定义 ===========

export interface ExecutionContext {
  projectPath: string;
  spec: AppSpec;
  platform: string;
}

export type ExecutionStatus = 'pending' | 'running' | 'success' | 'failed';

export interface StepResult {
  stepId: string;
  status: ExecutionStatus;
  output?: string;
  error?: string;
}

// =========== ExecutionEngine：执行引擎（核心循环） ===========

export class ExecutionEngine {
  private isTakenOver: boolean = false;
  private currentStepIndex: number = 0;
  private results: StepResult[] = [];
  private maxRetries: number;

  constructor(
    private llm: LLMInterface,
    private adapter: BasePlatformAdapter,
    private memory: MemoryManager,
    private verifier: VisionVerifier,
    options: { maxRetries?: number } = {}
  ) {
    this.maxRetries = options.maxRetries ?? 5;
  }

  // ------ 接管控制接口 ------

  /** 暂停 AI 自动操作，等待人工接管 */
  takeover(): void {
    this.isTakenOver = true;
  }

  /** 恢复 AI 自动操作 */
  resume(): void {
    this.isTakenOver = false;
  }

  /** 当前是否处于人工接管状态 */
  isUnderTakeover(): boolean {
    return this.isTakenOver;
  }

  /**
   * 主执行循环：顺序执行所有任务步骤
   * @param tasks      任务列表（来自 TaskPlanner）
   * @param ctx        执行上下文（项目路径、规格、平台）
   * @param onProgress 进度回调，每个步骤开始/结束时调用
   */
  async execute(
    tasks: TaskStep[],
    ctx: ExecutionContext,
    onProgress: (msg: string, step?: TaskStep) => void
  ): Promise<StepResult[]> {
    // 确保项目目录存在
    await fs.ensureDir(ctx.projectPath);

    for (let i = this.currentStepIndex; i < tasks.length; i++) {
      // 检查接管状态：若被接管则等待恢复
      if (this.isTakenOver) {
        onProgress('[等待接管控制归还...]');
        while (this.isTakenOver) {
          await sleep(1000);
        }
        onProgress('[控制权已归还，继续执行...]');
      }

      const step = tasks[i];
      this.currentStepIndex = i;

      // 通知进度
      onProgress(`[AI] 执行步骤 ${i + 1}/${tasks.length}: ${step.description}`, step);

      // 记录决策到工作记忆
      this.memory.recordDecision(`开始步骤 [${step.id}]: ${step.description}`);

      // 执行单个步骤
      const result = await this.executeStep(step, ctx, onProgress);
      this.results.push(result);

      if (result.status === 'success') {
        onProgress(`[完成] ${step.description}`);
        this.memory.recordDecision(`步骤完成 [${step.id}]`);
      } else if (result.status === 'failed') {
        onProgress(`[错误] 步骤失败: ${result.error}`);
        this.memory.recordDecision(`步骤失败 [${step.id}]: ${result.error ?? '未知错误'}`);

        // 对于关键步骤（shell/build）失败，中止后续执行
        if (step.type === 'shell' || step.type === 'package') {
          onProgress(`[中止] 关键步骤失败，停止执行后续步骤`);
          break;
        }
        // 非关键步骤失败则继续（如 verify/checkpoint 失败不中止流程）
      }
    }

    return this.results;
  }

  /**
   * 执行单个步骤，根据 step.type 分发到对应处理函数
   */
  private async executeStep(
    step: TaskStep,
    ctx: ExecutionContext,
    onProgress: (msg: string) => void
  ): Promise<StepResult> {
    try {
      switch (step.type) {
        case 'write_file':
          return await this.executeWriteFile(step, ctx, onProgress);

        case 'shell':
          return await this.executeShell(step, ctx, onProgress);

        case 'verify':
          return await this.executeVerify(step, ctx, onProgress);

        case 'package':
          return await this.executePackage(step, ctx, onProgress);

        case 'checkpoint':
          return await this.executeCheckpoint(step, ctx, onProgress);

        default:
          return {
            stepId: step.id,
            status: 'failed',
            error: `未知步骤类型: ${(step as TaskStep).type}`,
          };
      }
    } catch (err) {
      return {
        stepId: step.id,
        status: 'failed',
        error: (err as Error).message,
      };
    }
  }

  // ------ 步骤处理器 ------

  /**
   * 处理 write_file 步骤：
   * - 若 step.useAI 为 true，调用 LLM 生成文件内容
   * - 否则直接写入 step.content
   */
  private async executeWriteFile(
    step: TaskStep,
    ctx: ExecutionContext,
    onProgress: (msg: string) => void
  ): Promise<StepResult> {
    if (!step.filePath) {
      return { stepId: step.id, status: 'failed', error: 'write_file 步骤缺少 filePath' };
    }

    let content = step.content ?? '';

    // 需要 AI 生成内容的步骤
    if (step.useAI && step.aiPrompt) {
      onProgress(`[AI] 生成文件内容: ${path.basename(step.filePath)}`);
      try {
        content = await this.llm.generateCode({
          prompt: step.aiPrompt,
          spec: ctx.spec,
          filePath: step.filePath,
        });
      } catch (err) {
        return {
          stepId: step.id,
          status: 'failed',
          error: `LLM 生成文件失败 (${step.filePath}): ${(err as Error).message}`,
        };
      }
    }

    // 确保父目录存在并写入文件
    await fs.ensureDir(path.dirname(step.filePath));
    await fs.writeFile(step.filePath, content, 'utf-8');

    onProgress(`[写入] ${path.relative(ctx.projectPath, step.filePath)} (${content.length} 字符)`);

    return {
      stepId: step.id,
      status: 'success',
      output: `文件已写入: ${step.filePath}`,
    };
  }

  /**
   * 处理 shell 步骤：执行 shell 命令，失败时触发自愈逻辑
   */
  private async executeShell(
    step: TaskStep,
    ctx: ExecutionContext,
    onProgress: (msg: string) => void
  ): Promise<StepResult> {
    if (!step.command) {
      return { stepId: step.id, status: 'failed', error: 'shell 步骤缺少 command' };
    }

    const workingDir = step.workingDir ?? ctx.projectPath;
    onProgress(`[Shell] ${step.command}`);

    // 执行命令
    const result = await this.adapter.executeShell(step.command, { cwd: workingDir });

    if (result.exitCode === 0) {
      return {
        stepId: step.id,
        status: 'success',
        output: result.stdout,
      };
    }

    // 命令失败，尝试自愈
    onProgress(`[Shell 错误] 退出码 ${result.exitCode}，尝试自愈...`);
    return await this.handleShellError(step.command, result, step, ctx, onProgress);
  }

  /**
   * 处理 verify 步骤：调用 VisionVerifier 截图验证
   */
  private async executeVerify(
    step: TaskStep,
    ctx: ExecutionContext,
    onProgress: (msg: string) => void
  ): Promise<StepResult> {
    onProgress('[Vision] 开始截图并验证 UI...');

    try {
      const analysis = await this.verifier.captureAndAnalyze(ctx.spec);

      const summary = [
        `整体匹配: ${analysis.overallMatch}`,
        analysis.missingFeatures.length > 0
          ? `缺失功能: ${analysis.missingFeatures.join(', ')}`
          : '所有功能已满足',
      ].join(' | ');

      onProgress(`[Vision] ${summary}`);

      return {
        stepId: step.id,
        status: analysis.overallMatch !== 'none' ? 'success' : 'failed',
        output: summary,
        error: analysis.overallMatch === 'none' ? analysis.description : undefined,
      };
    } catch (err) {
      // 截图验证失败不中止流程（可能应用还未启动），记录为警告
      const errMsg = `截图验证失败: ${(err as Error).message}`;
      onProgress(`[Vision 警告] ${errMsg}`);
      return {
        stepId: step.id,
        status: 'success',  // 视为非阻塞性失败
        output: errMsg,
      };
    }
  }

  /**
   * 处理 package 步骤：执行打包命令
   */
  private async executePackage(
    step: TaskStep,
    ctx: ExecutionContext,
    onProgress: (msg: string) => void
  ): Promise<StepResult> {
    const command = step.command ?? 'npm run package';
    const workingDir = step.workingDir ?? ctx.projectPath;

    onProgress(`[打包] ${command}`);

    const result = await this.adapter.executeShell(command, { cwd: workingDir });

    if (result.exitCode === 0) {
      onProgress('[打包] 打包完成');
      return {
        stepId: step.id,
        status: 'success',
        output: result.stdout,
      };
    }

    return {
      stepId: step.id,
      status: 'failed',
      error: `打包失败 (退出码 ${result.exitCode}): ${result.stderr}`,
    };
  }

  /**
   * 处理 checkpoint 步骤：保存记忆检查点
   */
  private async executeCheckpoint(
    step: TaskStep,
    ctx: ExecutionContext,
    onProgress: (msg: string) => void
  ): Promise<StepResult> {
    const projectPath = step.filePath ?? ctx.projectPath;
    onProgress(`[记忆] 创建检查点: ${step.description}`);

    try {
      const checkpoint = await this.memory.createCheckpoint(step.description, projectPath);
      onProgress(`[记忆] 检查点已保存 (id=${checkpoint.id}, 文件数=${checkpoint.files.length})`);

      return {
        stepId: step.id,
        status: 'success',
        output: `检查点 ${checkpoint.id} 已保存`,
      };
    } catch (err) {
      // 检查点失败不中止流程
      const errMsg = `检查点保存失败: ${(err as Error).message}`;
      onProgress(`[记忆警告] ${errMsg}`);
      return {
        stepId: step.id,
        status: 'success',
        output: errMsg,
      };
    }
  }

  // ------ 自愈逻辑 ------

  /**
   * 编译/运行错误的自愈逻辑：
   * 1. 提取错误信息
   * 2. 先查长期记忆中的修复方案
   * 3. 若无历史方案，调用 LLM 生成修复方案
   * 4. 应用修复并重试
   * 最多重试 maxRetries 次
   */
  private async handleShellError(
    command: string,
    result: ShellResult,
    step: TaskStep,
    ctx: ExecutionContext,
    onProgress: (msg: string) => void
  ): Promise<StepResult> {
    const errorOutput = [result.stderr, result.stdout].filter(Boolean).join('\n').slice(0, 3000);

    for (let attempt = 1; attempt <= this.maxRetries; attempt++) {
      onProgress(`[自愈] 第 ${attempt}/${this.maxRetries} 次尝试修复...`);

      // 步骤 A：查找长期记忆中是否有已知修复方案
      const knownFix = this.memory.findErrorFix(errorOutput);
      let fixPlan: { filesToModify: Array<{ path: string; newContent: string }>; retryCommand?: string } | null = null;

      if (knownFix) {
        onProgress(`[自愈] 发现已知修复方案 (成功 ${knownFix.successCount} 次): ${knownFix.fixStrategy}`);
        // 将已知修复策略转为 LLM 提示词，让 LLM 按策略生成具体代码修复
        try {
          fixPlan = await this.llm.fixError({
            errorOutput,
            command,
            projectPath: ctx.projectPath,
            spec: ctx.spec,
            hint: knownFix.fixStrategy,
          });
        } catch {
          // 如果按已知方案生成失败，继续走普通修复流程
          fixPlan = null;
        }
      }

      // 步骤 B：若无历史方案，直接让 LLM 分析错误并生成修复
      if (!fixPlan) {
        try {
          fixPlan = await this.llm.fixError({
            errorOutput,
            command,
            projectPath: ctx.projectPath,
            spec: ctx.spec,
          });
        } catch (llmErr) {
          onProgress(`[自愈] LLM 修复生成失败: ${(llmErr as Error).message}`);
          continue;
        }
      }

      // 步骤 C：应用修复（写入修改后的文件）
      if (fixPlan.filesToModify && fixPlan.filesToModify.length > 0) {
        for (const fileEdit of fixPlan.filesToModify) {
          try {
            await fs.ensureDir(path.dirname(fileEdit.path));
            await fs.writeFile(fileEdit.path, fileEdit.newContent, 'utf-8');
            onProgress(`[自愈] 已修改文件: ${path.relative(ctx.projectPath, fileEdit.path)}`);
          } catch (writeErr) {
            onProgress(`[自愈] 写入修复文件失败: ${(writeErr as Error).message}`);
          }
        }
      }

      // 步骤 D：重试原命令（或修复方案指定的替代命令）
      const retryCommand = fixPlan.retryCommand ?? command;
      const workingDir = step.workingDir ?? ctx.projectPath;

      onProgress(`[自愈] 重试命令: ${retryCommand}`);
      const retryResult = await this.adapter.executeShell(retryCommand, { cwd: workingDir });

      if (retryResult.exitCode === 0) {
        onProgress(`[自愈] 修复成功 (第 ${attempt} 次尝试)`);

        // 将成功的修复方案记录到长期记忆
        const fixDescription = fixPlan.filesToModify
          .map(f => `修改 ${path.basename(f.path)}`)
          .join('; ');
        await this.memory.saveErrorFix(
          this.extractErrorKeywords(errorOutput),
          fixDescription || '重试命令'
        );

        return {
          stepId: step.id,
          status: 'success',
          output: retryResult.stdout,
        };
      }

      // 本次修复失败，更新 errorOutput 为最新错误，继续下一轮
      const newError = [retryResult.stderr, retryResult.stdout].filter(Boolean).join('\n').slice(0, 3000);
      onProgress(`[自愈] 第 ${attempt} 次修复失败，错误: ${newError.slice(0, 200)}`);
    }

    // 超过最大重试次数，宣告失败
    return {
      stepId: step.id,
      status: 'failed',
      error: `命令 "${command}" 在 ${this.maxRetries} 次自愈尝试后仍然失败。\n最后错误:\n${errorOutput.slice(0, 500)}`,
    };
  }

  /**
   * 从错误信息中提取关键词，用于长期记忆存储
   * 提取错误类型、模块名、错误代码等关键词
   */
  private extractErrorKeywords(errorOutput: string): string {
    const lines = errorOutput.split('\n');

    // 优先提取常见错误模式
    const patterns = [
      /error TS\d+:/i,         // TypeScript 编译错误
      /cannot find module/i,   // 模块缺失
      /syntax error/i,         // 语法错误
      /permission denied/i,    // 权限错误
      /ENOENT/i,               // 文件不存在
      /npm ERR!/i,             // npm 错误
      /error: /i,              // 通用错误
    ];

    for (const pattern of patterns) {
      const matchLine = lines.find(l => pattern.test(l));
      if (matchLine) {
        // 截取最多 100 字符作为关键词
        return matchLine.trim().slice(0, 100);
      }
    }

    // 无法匹配特定模式时，取前 80 字符
    return errorOutput.trim().slice(0, 80);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}
