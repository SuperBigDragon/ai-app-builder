import * as fs from 'fs-extra';
import * as path from 'path';
import * as crypto from 'crypto';

/**
 * FileOperations：文件系统操作工具类
 * 所有相对路径自动基于 baseDir 解析
 */
export class FileOperations {
  // 遍历时跳过的目录名（含 dist/release 避免扫描构建产物）
  private static readonly SKIP_DIRS = new Set([
    'node_modules',
    '.git',
    'dist',
    'release',
    '.next',
    'build',
    '__pycache__',
    '.DS_Store',
  ]);

  constructor(private baseDir: string = process.cwd()) {}

  /**
   * 将路径解析为绝对路径：
   * - 已经是绝对路径则直接使用
   * - 相对路径则基于 baseDir 拼接
   */
  private resolve(filePath: string): string {
    if (path.isAbsolute(filePath)) return filePath;
    return path.join(this.baseDir, filePath);
  }

  /**
   * 写入文件内容，自动递归创建父目录
   * @param filePath 文件路径（相对或绝对）
   * @param content  文件内容字符串
   */
  async write(filePath: string, content: string): Promise<void> {
    const absPath = this.resolve(filePath);
    // ensureDir 递归创建目录，不会因目录已存在而报错
    await fs.ensureDir(path.dirname(absPath));
    await fs.writeFile(absPath, content, 'utf-8');
  }

  /**
   * 读取文件全部内容
   * @param filePath 文件路径（相对或绝对）
   * @returns 文件内容字符串
   * @throws 文件不存在时抛出错误
   */
  async read(filePath: string): Promise<string> {
    const absPath = this.resolve(filePath);
    return fs.readFile(absPath, 'utf-8');
  }

  /**
   * 检查文件或目录是否存在
   * @param filePath 文件路径（相对或绝对）
   */
  async exists(filePath: string): Promise<boolean> {
    const absPath = this.resolve(filePath);
    return fs.pathExists(absPath);
  }

  /**
   * 递归列出目录下所有文件路径（绝对路径）
   * 自动跳过 node_modules、.git、dist、release 等目录
   * @param dir 要列出的目录路径（相对或绝对）
   * @returns 所有文件的绝对路径数组
   */
  async listFiles(dir: string): Promise<string[]> {
    const absDir = this.resolve(dir);
    const result: string[] = [];

    // 目录不存在时返回空数组
    if (!(await fs.pathExists(absDir))) return result;

    const walk = async (currentDir: string): Promise<void> => {
      let entries: fs.Dirent[];
      try {
        entries = await fs.readdir(currentDir, { withFileTypes: true });
      } catch {
        // 无权限或路径错误时静默跳过
        return;
      }

      for (const entry of entries) {
        const fullPath = path.join(currentDir, entry.name);

        if (entry.isDirectory()) {
          // 跳过不需要遍历的目录
          if (!FileOperations.SKIP_DIRS.has(entry.name)) {
            await walk(fullPath);
          }
        } else if (entry.isFile()) {
          result.push(fullPath);
        }
      }
    };

    await walk(absDir);
    return result;
  }

  /**
   * 计算文件内容的 MD5 哈希值
   * @param filePath 文件路径（相对或绝对）
   * @returns 32 位十六进制哈希字符串
   */
  async hash(filePath: string): Promise<string> {
    const absPath = this.resolve(filePath);
    const content = await fs.readFile(absPath);
    return crypto.createHash('md5').update(content).digest('hex');
  }

  /**
   * 删除文件或目录（目录会递归删除）
   * @param filePath 文件或目录路径（相对或绝对）
   */
  async remove(filePath: string): Promise<void> {
    const absPath = this.resolve(filePath);
    await fs.remove(absPath);
  }

  /**
   * 复制文件或目录
   * @param src  源路径（相对或绝对）
   * @param dest 目标路径（相对或绝对）
   */
  async copy(src: string, dest: string): Promise<void> {
    const absSrc = this.resolve(src);
    const absDest = this.resolve(dest);
    await fs.copy(absSrc, absDest, { overwrite: true });
  }

  /**
   * 确保目录存在，不存在则递归创建
   * @param dir 目录路径（相对或绝对）
   */
  async ensureDir(dir: string): Promise<void> {
    const absDir = this.resolve(dir);
    await fs.ensureDir(absDir);
  }

  /**
   * 获取文件元信息（大小、修改时间等）
   * @param filePath 文件路径（相对或绝对）
   * @returns fs.Stats 对象，文件不存在时返回 null
   */
  async stat(filePath: string): Promise<fs.Stats | null> {
    const absPath = this.resolve(filePath);
    try {
      return await fs.stat(absPath);
    } catch {
      return null;
    }
  }

  /**
   * 修改 baseDir（所有后续相对路径都以此为根）
   */
  setBaseDir(baseDir: string): void {
    this.baseDir = baseDir;
  }

  /**
   * 获取当前 baseDir
   */
  getBaseDir(): string {
    return this.baseDir;
  }
}
