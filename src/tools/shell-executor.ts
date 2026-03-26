import { exec, spawn } from 'child_process';
import { promisify } from 'util';
import * as path from 'path';
import type { ShellResult } from '../platform/base-adapter';

const execAsync = promisify(exec);

// Shell 执行选项
export interface ShellRunOptions {
  timeout?: number;  // 超时时间（毫秒）
  cwd?: string;      // 工作目录覆盖
}

// 流式执行选项
export interface ShellStreamOptions {
  cwd?: string;
}

/**
 * ShellExecutor：跨平台 Shell 命令执行器
 * 支持同步捕获和流式实时输出两种模式
 */
export class ShellExecutor {
  // 默认超时：5 分钟
  private static readonly DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;

  constructor(private cwd: string = process.cwd()) {}

  /**
   * 执行命令并等待结果（适合输出量不大、需要完整结果的命令）
   * @param command  要执行的命令字符串
   * @param options  可选配置：超时时间、工作目录
   */
  async run(command: string, options?: ShellRunOptions): Promise<ShellResult> {
    const workingDir = options?.cwd ?? this.cwd;
    const timeout = options?.timeout ?? ShellExecutor.DEFAULT_TIMEOUT_MS;

    // 根据平台决定 shell 类型
    const wrappedCommand = this.wrapCommand(command, workingDir);

    try {
      const { stdout, stderr } = await execAsync(wrappedCommand, {
        timeout,
        maxBuffer: 50 * 1024 * 1024, // 50MB 缓冲区
        env: {
          ...process.env,
          // 在 PATH 中追加常见工具目录，避免找不到 npm/node 等
          PATH: [
            process.env.PATH,
            '/usr/local/bin',
            '/usr/bin',
            '/bin',
            path.join(process.env.HOME ?? '', '.nvm', 'versions', 'node', 'current', 'bin'),
          ].filter(Boolean).join(':'),
        },
      });

      return {
        stdout: stdout.trim(),
        stderr: stderr.trim(),
        exitCode: 0,
        failed: false,
      };
    } catch (err: unknown) {
      // execAsync 在非零退出码时会抛出错误，需要从错误对象中提取信息
      const error = err as NodeJS.ErrnoException & {
        stdout?: string;
        stderr?: string;
        code?: number | string;
        killed?: boolean;
      };

      // 超时情况
      if (error.killed || error.code === 'ETIMEDOUT') {
        return {
          stdout: error.stdout?.trim() ?? '',
          stderr: `命令执行超时（${timeout}ms）`,
          exitCode: 124, // 标准超时退出码
          failed: true,
        };
      }

      const exitCode = typeof error.code === 'number' ? error.code : 1;
      return {
        stdout: error.stdout?.trim() ?? '',
        stderr: error.stderr?.trim() ?? error.message,
        exitCode,
        failed: true,
      };
    }
  }

  /**
   * 流式执行命令，实时回调 stdout/stderr 数据
   * 适合 npm install、构建等耗时较长需要实时反馈的命令
   * @param command  要执行的命令字符串
   * @param onData   每收到数据时的回调函数
   * @param options  可选配置：工作目录
   */
  async runStreaming(
    command: string,
    onData: (data: string) => void,
    options?: ShellStreamOptions
  ): Promise<ShellResult> {
    const workingDir = options?.cwd ?? this.cwd;

    return new Promise<ShellResult>((resolve) => {
      // 使用 spawn 进行流式输出
      const [shellBin, shellArg] = this.getShellBinAndArg();
      const child = spawn(shellBin, [shellArg, command], {
        cwd: workingDir,
        env: {
          ...process.env,
          PATH: [
            process.env.PATH,
            '/usr/local/bin',
            '/usr/bin',
            '/bin',
          ].filter(Boolean).join(':'),
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      let stdoutBuf = '';
      let stderrBuf = '';

      // 实时接收 stdout
      child.stdout?.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf-8');
        stdoutBuf += text;
        onData(text);
      });

      // 实时接收 stderr（构建工具常把进度信息输出到 stderr）
      child.stderr?.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf-8');
        stderrBuf += text;
        onData(text);
      });

      child.on('close', (code) => {
        const exitCode = code ?? 1;
        resolve({
          stdout: stdoutBuf.trim(),
          stderr: stderrBuf.trim(),
          exitCode,
          failed: exitCode !== 0,
        });
      });

      child.on('error', (err) => {
        resolve({
          stdout: stdoutBuf.trim(),
          stderr: `进程启动失败: ${err.message}`,
          exitCode: 1,
          failed: true,
        });
      });
    });
  }

  /**
   * 修改默认工作目录
   * @param cwd 新的工作目录路径
   */
  setCwd(cwd: string): void {
    this.cwd = cwd;
  }

  /**
   * 获取当前工作目录
   */
  getCwd(): string {
    return this.cwd;
  }

  // ──────────── 私有辅助方法 ────────────

  /**
   * 根据操作系统包装命令：
   * - Windows: cmd /c "cd /d <cwd> && <command>"
   * - Unix: bash -c "cd '<cwd>' && <command>"
   */
  private wrapCommand(command: string, cwd: string): string {
    if (process.platform === 'win32') {
      // Windows：使用 cmd /c 并用 cd /d 切换驱动器 + 目录
      const safeCwd = cwd.replace(/"/g, '\\"');
      return `cmd /c "cd /d "${safeCwd}" && ${command}"`;
    } else {
      // Unix/macOS：使用 bash -c，先 cd 再执行命令
      const safeCwd = cwd.replace(/'/g, "'\\''");
      return `bash -c 'cd '${safeCwd}' && ${command}'`;
    }
  }

  /**
   * 获取当前平台对应的 shell 可执行文件和 -c 参数
   */
  private getShellBinAndArg(): [string, string] {
    if (process.platform === 'win32') {
      return ['cmd', '/c'];
    }
    return ['bash', '-c'];
  }
}
