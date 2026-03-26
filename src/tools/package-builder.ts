import * as path from 'path';
import * as fs from 'fs-extra';
import * as archiver from 'archiver';
import { ShellExecutor } from './shell-executor';
import { FileOperations } from './file-operations';
import type { AppSpec } from '../llm/anthropic';

// ─── 构建结果类型 ─────────────────────────────────────────────────────────────

export interface BuildResult {
  success: boolean;
  outputPath?: string;   // 输出文件或目录的路径
  outputSize?: number;   // 输出大小（字节）
  error?: string;        // 失败时的错误信息
}

// ─── PackageBuilder：项目安装、构建和打包器 ───────────────────────────────────

/**
 * PackageBuilder 封装了从依赖安装到最终打包的完整流水线。
 * 每个阶段都支持可选的进度回调，便于 CLI 实时显示输出。
 */
export class PackageBuilder {
  constructor(
    private shell: ShellExecutor,
    private fileOps: FileOperations
  ) {}

  // ── 依赖安装 ──────────────────────────────────────────────────────────────────

  /**
   * 在指定项目目录中执行 npm install
   * @param projectPath  项目根目录
   * @param onProgress   实时进度回调（每收到一行输出时触发）
   */
  async install(
    projectPath: string,
    onProgress?: (data: string) => void
  ): Promise<BuildResult> {
    // 检查 package.json 是否存在
    const pkgExists = await this.fileOps.exists(path.join(projectPath, 'package.json'));
    if (!pkgExists) {
      return {
        success: false,
        error: `package.json 不存在于: ${projectPath}`,
      };
    }

    onProgress?.(`[安装] 在 ${projectPath} 执行 npm install...\n`);

    // 使用流式执行，实时回显安装进度
    const result = await this.shell.runStreaming(
      // --prefer-offline 优先使用缓存；--no-audit 跳过安全审计（加速安装）
      'npm install --prefer-offline --no-audit',
      (data) => onProgress?.(data),
      { cwd: projectPath }
    );

    if (!result.failed) {
      onProgress?.('[安装] 依赖安装完成\n');
      return { success: true };
    }

    const errorMsg = [result.stderr, result.stdout]
      .filter(Boolean)
      .join('\n')
      .slice(0, 2000);

    return {
      success: false,
      error: `npm install 失败:\n${errorMsg}`,
    };
  }

  // ── 编译构建 ──────────────────────────────────────────────────────────────────

  /**
   * 在指定项目目录中执行 npm run build
   * @param projectPath  项目根目录
   * @param onProgress   实时进度回调
   */
  async build(
    projectPath: string,
    onProgress?: (data: string) => void
  ): Promise<BuildResult> {
    onProgress?.(`[构建] 执行 npm run build...\n`);

    const result = await this.shell.runStreaming(
      'npm run build',
      (data) => onProgress?.(data),
      { cwd: projectPath }
    );

    if (!result.failed) {
      onProgress?.('[构建] 构建完成\n');

      // 尝试找到构建产物目录并获取大小
      const distPath = path.join(projectPath, 'dist');
      const distExists = await this.fileOps.exists(distPath);
      const outputSize = distExists ? await this.getDirSize(distPath) : undefined;

      return {
        success: true,
        outputPath: distExists ? distPath : undefined,
        outputSize,
      };
    }

    // 提取关键错误信息（取前 3000 字符避免日志过长）
    const errorMsg = [result.stderr, result.stdout]
      .filter(Boolean)
      .join('\n')
      .slice(0, 3000);

    return {
      success: false,
      error: `构建失败:\n${errorMsg}`,
    };
  }

  // ── 打包分发 ──────────────────────────────────────────────────────────────────

  /**
   * 使用 electron-builder 将 Electron 应用打包为可分发格式
   * 根据当前平台（或 spec.platform）选择打包目标
   * @param spec         应用规格
   * @param projectPath  项目根目录
   * @param onProgress   实时进度回调
   */
  async package(
    spec: AppSpec,
    projectPath: string,
    onProgress?: (data: string) => void
  ): Promise<BuildResult> {
    // 确定打包平台参数
    const platformFlag = this.getPlatformFlag(spec.platform);
    const packageCmd = `npm run package${platformFlag ? `:${platformFlag}` : ''}`;

    onProgress?.(`[打包] 执行 ${packageCmd}...\n`);

    const result = await this.shell.runStreaming(
      packageCmd,
      (data) => onProgress?.(data),
      { cwd: projectPath }
    );

    // 寻找 release 目录下的输出文件
    const releasePath = path.join(projectPath, 'release');
    const releaseExists = await this.fileOps.exists(releasePath);

    if (!result.failed || releaseExists) {
      // 找到最新的打包产物
      const outputFile = await this.findLatestArtifact(releasePath, spec);
      const outputSize = outputFile
        ? await this.getOutputSize(outputFile)
        : undefined;

      onProgress?.(`[打包] 打包完成${outputFile ? `: ${outputFile}` : ''}\n`);

      return {
        success: true,
        outputPath: outputFile ?? releasePath,
        outputSize,
      };
    }

    const errorMsg = [result.stderr, result.stdout]
      .filter(Boolean)
      .join('\n')
      .slice(0, 3000);

    return {
      success: false,
      error: `打包失败:\n${errorMsg}`,
    };
  }

  // ── 压缩归档 ──────────────────────────────────────────────────────────────────

  /**
   * 将目录压缩为 ZIP 文件
   * @param sourceDir  要压缩的源目录路径
   * @param destZip    输出 ZIP 文件路径
   */
  async compress(sourceDir: string, destZip: string): Promise<BuildResult> {
    // 确保源目录存在
    const sourceExists = await this.fileOps.exists(sourceDir);
    if (!sourceExists) {
      return {
        success: false,
        error: `源目录不存在: ${sourceDir}`,
      };
    }

    // 确保输出目录存在
    await this.fileOps.ensureDir(path.dirname(destZip));

    return new Promise<BuildResult>((resolve) => {
      // 创建输出文件流
      const output = fs.createWriteStream(destZip);

      // 使用 archiver 创建 ZIP 归档
      const archive = archiver.create('zip', {
        zlib: { level: 6 }, // 压缩级别 0-9，6 是平衡速度和压缩率的默认值
      });

      output.on('close', async () => {
        try {
          const stats = await fs.stat(destZip);
          resolve({
            success: true,
            outputPath: destZip,
            outputSize: stats.size,
          });
        } catch {
          resolve({ success: true, outputPath: destZip });
        }
      });

      archive.on('error', (err: Error) => {
        resolve({
          success: false,
          error: `压缩失败: ${err.message}`,
        });
      });

      // 将归档输出管道连接到文件流
      archive.pipe(output);

      // 添加整个目录，目录内容放在 ZIP 根目录下
      archive.directory(sourceDir, false);

      // 完成归档（不再添加更多文件）
      archive.finalize();
    });
  }

  // ── 工具方法 ──────────────────────────────────────────────────────────────────

  /**
   * 获取文件大小（字节），文件不存在时返回 0
   * @param filePath 文件路径
   * @returns 文件大小（字节）
   */
  async getOutputSize(filePath: string): Promise<number> {
    try {
      const stats = await fs.stat(filePath);
      return stats.size;
    } catch {
      return 0;
    }
  }

  // ── 私有辅助方法 ──────────────────────────────────────────────────────────────

  /**
   * 根据目标平台字符串返回 npm 脚本后缀
   * 对应 package.json 中的 package:win / package:mac / package:linux
   */
  private getPlatformFlag(platform: string): string | null {
    switch (platform.toLowerCase()) {
      case 'windows':
      case 'win':
      case 'win32':
        return 'win';
      case 'mac':
      case 'macos':
      case 'darwin':
        return 'mac';
      case 'linux':
        return 'linux';
      default:
        // 未知平台：不加后缀，由 electron-builder 自动检测当前系统
        return null;
    }
  }

  /**
   * 在 release 目录中寻找最新的打包产物文件
   * 优先匹配 .exe（Windows）、.dmg（macOS）、.AppImage（Linux）
   */
  private async findLatestArtifact(
    releaseDir: string,
    spec: AppSpec
  ): Promise<string | undefined> {
    const exists = await this.fileOps.exists(releaseDir);
    if (!exists) return undefined;

    // 根据平台确定期望的文件扩展名
    const extMap: Record<string, string[]> = {
      windows: ['.exe', '.msi', '.nsis'],
      win: ['.exe', '.msi'],
      mac: ['.dmg', '.pkg'],
      macos: ['.dmg', '.pkg'],
      linux: ['.AppImage', '.deb', '.rpm'],
    };

    const targetExts =
      extMap[spec.platform.toLowerCase()] ??
      ['.exe', '.dmg', '.AppImage', '.zip'];

    // 递归遍历 release 目录找到匹配的文件
    try {
      const allFiles = await this.fileOps.listFiles(releaseDir);
      const artifacts = allFiles.filter((f) =>
        targetExts.some((ext) => f.toLowerCase().endsWith(ext))
      );

      if (artifacts.length === 0) return undefined;

      // 返回最新修改的文件
      const withStats = await Promise.all(
        artifacts.map(async (f) => ({
          path: f,
          mtime: (await fs.stat(f)).mtimeMs,
        }))
      );
      withStats.sort((a, b) => b.mtime - a.mtime);
      return withStats[0].path;
    } catch {
      return undefined;
    }
  }

  /**
   * 递归计算目录总大小（字节）
   */
  private async getDirSize(dirPath: string): Promise<number> {
    try {
      const files = await this.fileOps.listFiles(dirPath);
      let total = 0;
      for (const f of files) {
        try {
          const s = await fs.stat(f);
          total += s.size;
        } catch {
          // 忽略无法读取的文件
        }
      }
      return total;
    } catch {
      return 0;
    }
  }
}
