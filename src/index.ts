import * as dotenv from 'dotenv';
import * as readline from 'readline';
import * as path from 'path';
import * as fs from 'fs-extra';
import chalk from 'chalk';
import * as os from 'os';

import { AnthropicLLM } from './llm/anthropic';
import type { AppSpec } from './llm/anthropic';
import { createAdapter } from './platform';
import type { BasePlatformAdapter } from './platform';
import { FileMemoryService } from './memory';
import type { MemoryService } from './memory';
import { IntentParser } from './core/intent-parser';
import { TaskPlanner } from './core/task-planner';
import { ExecutionEngine } from './core/execution-engine';
import type { StepResult } from './core/execution-engine';
import { VisionVerifier } from './core/vision-verifier';
import { CodeGenerator } from './tools/code-generator';
import { ShellExecutor } from './tools/shell-executor';
import { FileOperations } from './tools/file-operations';
import { PackageBuilder } from './tools/package-builder';

// 加载 .env 文件中的环境变量
dotenv.config();

// ─── 常量配置 ──────────────────────────────────────────────────────────────────

/** AI App Builder 的工作根目录（用于存放记忆数据库和生成的项目） */
const AGENT_HOME = path.join(os.homedir(), '.ai-app-builder');

/** 内存数据库路径 */
const MEMORY_DB_PATH = path.join(AGENT_HOME, 'memory');

/** 任务模板路径 */
const TEMPLATES_PATH = path.join(AGENT_HOME, 'config', 'default-templates.json');

/** 生成项目的根目录 */
const PROJECTS_ROOT = path.join(AGENT_HOME, 'projects');

// ─── AI App Builder 主类 ─────────────────────────────────────────────────────

interface AgentDependencies {
  llm?: AnthropicLLM;
  adapter?: BasePlatformAdapter;
  memory?: MemoryService;
}

class AIAgent {
  private llm: AnthropicLLM;
  private adapter: BasePlatformAdapter;
  private memory: MemoryService;
  private intentParser: IntentParser;
  private taskPlanner: TaskPlanner;
  private executionEngine: ExecutionEngine;
  private visionVerifier: VisionVerifier;
  private codeGenerator: CodeGenerator;
  private shellExecutor: ShellExecutor;
  private fileOps: FileOperations;
  private packageBuilder: PackageBuilder;

  constructor(dependencies: AgentDependencies = {}) {
    // ── 初始化 LLM 客户端 ────────────────────────────────────────────────────
    this.llm = dependencies.llm ?? new AnthropicLLM(process.env.ANTHROPIC_API_KEY);

    // ── 初始化平台适配器（自动检测当前操作系统）────────────────────────────
    this.adapter = dependencies.adapter ?? createAdapter();

    // ── 初始化工具层 ─────────────────────────────────────────────────────────
    this.shellExecutor = new ShellExecutor(PROJECTS_ROOT);
    this.fileOps = new FileOperations(PROJECTS_ROOT);
    this.packageBuilder = new PackageBuilder(this.shellExecutor, this.fileOps);
    this.codeGenerator = new CodeGenerator(this.llm, this.fileOps);

    // ── 初始化记忆服务（默认使用本地文件实现）───────────────────────────────
    this.memory = dependencies.memory ?? new FileMemoryService(MEMORY_DB_PATH);

    // ── 初始化核心处理层 ─────────────────────────────────────────────────────
    this.intentParser = new IntentParser(this.llm);
    this.taskPlanner = new TaskPlanner(this.llm, TEMPLATES_PATH);
    this.visionVerifier = new VisionVerifier(this.llm, this.adapter);

    // ── 初始化执行引擎（最大自愈重试 5 次）──────────────────────────────────
    this.executionEngine = new ExecutionEngine(
      this.llm,
      this.adapter,
      this.memory,
      this.visionVerifier,
      { maxRetries: 5 }
    );
  }

  /**
   * 处理用户需求：解析意图 → 规划任务 → 执行 → 输出结果
   * @param userInput 用户输入的自然语言需求
   */
  async handleRequest(userInput: string): Promise<void> {
    console.log('');
    this.showProgress('正在解析您的需求...');

    // ── 步骤 1：解析用户意图为结构化 AppSpec ────────────────────────────────
    let spec: AppSpec;
    try {
      const memoryContext = this.memory.getWorkingMemory();
      spec = await this.intentParser.parse(userInput, memoryContext);
    } catch (err) {
      console.error(chalk.red(`\n[错误] 需求解析失败: ${(err as Error).message}`));
      return;
    }

    // ── 步骤 2：展示解析结果，等待用户确认 ──────────────────────────────────
    this.displayAppSpec(spec);

    const confirmed = await this.askConfirmation(
      chalk.yellow('\n是否开始构建？(yes/no): ')
    );
    if (!confirmed) {
      console.log(chalk.gray('已取消。您可以重新描述需求。'));
      return;
    }

    // ── 步骤 3：确定项目路径并规划任务 ─────────────────────────────────────
    const projectPath = path.join(
      PROJECTS_ROOT,
      `${spec.app_name}_${Date.now()}`
    );
    await fs.ensureDir(projectPath);

    console.log(chalk.cyan(`\n[AI] 项目路径: ${projectPath}`));
    this.showProgress('正在规划任务步骤...');

    let tasks;
    try {
      tasks = await this.taskPlanner.plan(spec, projectPath);
    } catch (err) {
      console.error(chalk.red(`\n[错误] 任务规划失败: ${(err as Error).message}`));
      return;
    }

    console.log(
      chalk.cyan(
        `[AI] 已规划 ${tasks.length} 个任务步骤`
      )
    );
    tasks.forEach((t, i) => {
      console.log(
        chalk.gray(`     ${String(i + 1).padStart(2, '0')}. [${t.type}] ${t.description}`)
      );
    });

    // ── 步骤 4：执行任务（带进度显示）──────────────────────────────────────
    console.log(chalk.cyan('\n[AI] 开始执行任务...\n'));

    let results: StepResult[];
    const startTime = Date.now();

    try {
      results = await this.executionEngine.execute(
        tasks,
        {
          projectPath,
          spec,
          platform: this.adapter.name,
        },
        (msg, step) => {
          // 根据消息前缀使用不同颜色
          if (msg.startsWith('[AI]') || msg.startsWith('[写入]')) {
            console.log(chalk.cyan(msg));
          } else if (msg.startsWith('[Shell]') || msg.startsWith('[打包]')) {
            console.log(chalk.blue(msg));
          } else if (msg.startsWith('[错误]') || msg.startsWith('[中止]')) {
            console.log(chalk.red(msg));
          } else if (msg.startsWith('[完成]')) {
            console.log(chalk.green(msg));
          } else if (msg.startsWith('[自愈]')) {
            console.log(chalk.yellow(msg));
          } else if (msg.startsWith('[记忆]')) {
            console.log(chalk.magenta(msg));
          } else if (msg.startsWith('[Vision]')) {
            console.log(chalk.blue(msg));
          } else {
            console.log(chalk.gray(msg));
          }
        }
      );
    } catch (err) {
      console.error(chalk.red(`\n[致命错误] 任务执行中断: ${(err as Error).message}`));
      return;
    }

    const elapsed = Math.round((Date.now() - startTime) / 1000);

    // ── 步骤 5：汇总并显示结果 ──────────────────────────────────────────────
    this.displayResults(results, projectPath, spec, elapsed);
  }

  /**
   * 用彩色前缀显示进度信息
   */
  private showProgress(msg: string): void {
    console.log(chalk.cyan(`[AI] ${msg}`));
  }

  /**
   * 展示解析后的 AppSpec 摘要
   */
  private displayAppSpec(spec: AppSpec): void {
    console.log('\n' + chalk.bold.white('─'.repeat(50)));
    console.log(chalk.bold.white('  解析结果'));
    console.log(chalk.bold.white('─'.repeat(50)));
    console.log(
      chalk.white(`  应用名称: `) +
        chalk.yellow(spec.display_name) +
        chalk.gray(` (${spec.app_name})`)
    );
    console.log(chalk.white(`  描    述: `) + chalk.gray(spec.description));
    console.log(
      chalk.white(`  应用类型: `) + chalk.cyan(spec.app_type)
    );
    console.log(
      chalk.white(`  目标平台: `) + chalk.cyan(spec.platform)
    );
    console.log(chalk.white(`  功能列表:`));
    spec.features.forEach((f, i) => {
      const priorityColor =
        f.priority === 'high'
          ? chalk.red
          : f.priority === 'low'
          ? chalk.gray
          : chalk.yellow;
      console.log(
        chalk.white(`    ${i + 1}. `) +
          priorityColor(`[${f.priority ?? 'medium'}]`) +
          chalk.white(` ${f.name}: `) +
          chalk.gray(f.description)
      );
    });
    if (spec.tech_stack) {
      console.log(chalk.white(`  技术栈:`));
      Object.entries(spec.tech_stack).forEach(([k, v]) => {
        if (v) {
          console.log(chalk.gray(`    - ${k}: ${v}`));
        }
      });
    }
    console.log(chalk.bold.white('─'.repeat(50)));
  }

  /**
   * 展示任务执行结果汇总
   */
  private displayResults(
    results: StepResult[],
    projectPath: string,
    spec: AppSpec,
    elapsedSec: number
  ): void {
    const successCount = results.filter((r) => r.status === 'success').length;
    const failCount = results.filter((r) => r.status === 'failed').length;

    console.log('\n' + chalk.bold.white('─'.repeat(50)));
    console.log(chalk.bold.white('  执行结果汇总'));
    console.log(chalk.bold.white('─'.repeat(50)));
    console.log(
      chalk.white(`  总步骤数: `) +
        chalk.cyan(results.length) +
        chalk.white(`  成功: `) +
        chalk.green(successCount) +
        chalk.white(`  失败: `) +
        (failCount > 0 ? chalk.red(failCount) : chalk.gray(failCount))
    );
    console.log(chalk.white(`  耗    时: `) + chalk.cyan(`${elapsedSec} 秒`));
    console.log(chalk.white(`  项目路径: `) + chalk.yellow(projectPath));

    // 显示失败步骤的错误信息
    const failedSteps = results.filter((r) => r.status === 'failed');
    if (failedSteps.length > 0) {
      console.log(chalk.red(`\n  失败步骤:`));
      failedSteps.forEach((s) => {
        console.log(
          chalk.red(`    ✗ ${s.stepId}: `) +
            chalk.gray(s.error?.slice(0, 120) ?? '未知错误')
        );
      });
    }

    // 尝试显示输出产物信息
    this.displayArtifacts(projectPath, spec);

    console.log(chalk.bold.white('─'.repeat(50)));

    if (failCount === 0) {
      console.log(
        chalk.bold.green('\n  构建完成！请查看上方的交付物路径。')
      );
    } else {
      console.log(
        chalk.bold.yellow(
          `\n  构建完成（有 ${failCount} 个步骤失败）。请检查上方的错误信息。`
        )
      );
    }
  }

  /**
   * 扫描并显示项目交付物（dist、release 目录）
   */
  private displayArtifacts(projectPath: string, spec: AppSpec): void {
    const artifactDirs = [
      path.join(projectPath, 'release'),
      path.join(projectPath, 'dist'),
    ];

    let foundAny = false;
    for (const dir of artifactDirs) {
      try {
        if (fs.existsSync(dir)) {
          const stats = fs.statSync(dir);
          if (stats.isDirectory()) {
            const sizeMB = this.getDirSizeSync(dir) / (1024 * 1024);
            if (!foundAny) {
              console.log(chalk.white(`\n  交付物:`));
              foundAny = true;
            }
            console.log(
              chalk.green(`    ✓ ${path.basename(dir)}/`) +
                chalk.gray(` (${sizeMB.toFixed(2)} MB)  ${dir}`)
            );
          }
        }
      } catch {
        // 忽略无法读取的目录
      }
    }
  }

  /**
   * 同步计算目录大小（字节）
   * 仅用于显示，不需要精确值，跳过符号链接和无法读取的文件
   */
  private getDirSizeSync(dirPath: string): number {
    let total = 0;
    try {
      const entries = fs.readdirSync(dirPath, { withFileTypes: true });
      for (const entry of entries) {
        const fullPath = path.join(dirPath, entry.name);
        try {
          if (entry.isFile()) {
            total += fs.statSync(fullPath).size;
          } else if (entry.isDirectory() && entry.name !== 'node_modules') {
            total += this.getDirSizeSync(fullPath);
          }
        } catch {
          // 忽略无法访问的文件
        }
      }
    } catch {
      // 目录无法读取时返回 0
    }
    return total;
  }

  /**
   * 向用户提问，返回 true（yes）或 false（no）
   */
  private askConfirmation(question: string): Promise<boolean> {
    return new Promise((resolve) => {
      const rl = readline.createInterface({
        input: process.stdin,
        output: process.stdout,
      });

      rl.question(question, (answer) => {
        rl.close();
        const normalized = answer.trim().toLowerCase();
        resolve(
          normalized === 'yes' ||
            normalized === 'y' ||
            normalized === '是' ||
            normalized === '确认'
        );
      });
    });
  }
}

// ─── CLI 主函数 ───────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  // 打印欢迎横幅
  console.log(chalk.cyan('╔══════════════════════════════════════════╗'));
  console.log(chalk.cyan('║   AI App Builder                        ║'));
  console.log(chalk.cyan('║   把一句需求变成可运行应用               ║'));
  console.log(chalk.cyan('║   模型: claude-opus-4-6                  ║'));
  console.log(chalk.cyan('╚══════════════════════════════════════════╝'));

  // 检查 API Key
  if (!process.env.ANTHROPIC_API_KEY) {
    console.error(
      chalk.red(
        '\n[错误] 请设置 ANTHROPIC_API_KEY 环境变量\n' +
          '  方式一: export ANTHROPIC_API_KEY=your_key\n' +
          '  方式二: 在项目根目录创建 .env 文件并添加 ANTHROPIC_API_KEY=your_key'
      )
    );
    process.exit(1);
  }

  // 确保工作目录存在
  await fs.ensureDir(path.join(os.homedir(), '.ai-app-builder', 'projects'));
  await fs.ensureDir(path.join(os.homedir(), '.ai-app-builder', 'memory'));

  // 初始化 Agent
  let agent: AIAgent;
  try {
    agent = new AIAgent();
  } catch (err) {
    console.error(chalk.red(`\n[错误] Agent 初始化失败: ${(err as Error).message}`));
    process.exit(1);
  }

  console.log(
    chalk.gray(
      '\n  项目将生成到: ' + path.join(os.homedir(), '.ai-app-builder', 'projects')
    )
  );
  console.log(chalk.gray('  输入 exit 或按 Ctrl+C 退出\n'));

  // 创建 readline 接口
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  // 优雅退出处理
  rl.on('close', () => {
    console.log(chalk.cyan('\n再见！'));
    process.exit(0);
  });

  process.on('SIGINT', () => {
    console.log(chalk.cyan('\n\n收到中断信号，正在退出...'));
    rl.close();
  });

  // ── 主交互循环 ──────────────────────────────────────────────────────────────

  const ask = (): void => {
    rl.question(
      chalk.green('> ') + chalk.white('请描述您想要的应用 (输入 exit 退出): '),
      async (input) => {
        const trimmed = input.trim();

        // 退出命令
        if (
          trimmed.toLowerCase() === 'exit' ||
          trimmed.toLowerCase() === 'quit' ||
          trimmed === 'q'
        ) {
          console.log(chalk.cyan('再见！'));
          rl.close();
          return;
        }

        // 空输入直接继续
        if (!trimmed) {
          ask();
          return;
        }

        // 处理用户需求
        try {
          await agent.handleRequest(trimmed);
        } catch (err) {
          console.error(
            chalk.red(`\n[未处理错误] ${(err as Error).message}`)
          );
          if (process.env.DEBUG) {
            console.error((err as Error).stack);
          }
        }

        // 继续等待下一个需求
        ask();
      }
    );
  };

  ask();
}

// 启动主函数
main().catch((err) => {
  console.error(chalk.red(`\n[启动失败] ${(err as Error).message}`));
  if (process.env.DEBUG) {
    console.error((err as Error).stack);
  }
  process.exit(1);
});
