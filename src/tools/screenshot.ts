import * as fs from 'fs-extra';
import * as path from 'path';

// ─── Screenshot：截图工具 ─────────────────────────────────────────────────────

/**
 * Screenshot 封装了桌面截图功能。
 * 使用 screenshot-desktop 在有显示输出的环境中截图；
 * 无图形界面（headless）环境下自动降级返回 1×1 空白 PNG。
 */
export class Screenshot {
  constructor(private outputDir: string = './tmp') {}

  // ── 公共方法 ──────────────────────────────────────────────────────────────────

  /**
   * 截取当前屏幕，返回 PNG Buffer
   * 如果处于 headless 环境或截图失败，返回 1×1 的空白 PNG
   */
  async capture(): Promise<Buffer> {
    try {
      // 动态 require，避免在无法加载 native 模块的环境中直接报错
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const screenshotDesktop = require('screenshot-desktop') as (options?: {
        format?: 'png' | 'jpg';
        screen?: number;
      }) => Promise<Buffer>;

      const buffer = await screenshotDesktop({ format: 'png' });
      return buffer;
    } catch (err) {
      // headless 环境（CI、无显示器服务器）截图会失败
      // 返回最小合法 PNG（1×1 透明像素），让流程继续而不中断
      console.warn(
        `[Screenshot] 截图失败（可能是 headless 环境），返回空白 PNG: ${(err as Error).message}`
      );
      return Screenshot.createBlankPng();
    }
  }

  /**
   * 截图并保存为文件
   * @param filename  可选文件名（不含路径）；默认使用时间戳命名
   * @returns 保存后的完整文件路径
   */
  async captureToFile(filename?: string): Promise<string> {
    // 确保输出目录存在
    await fs.ensureDir(this.outputDir);

    // 生成文件名
    const name = filename ?? `screenshot_${Date.now()}.png`;
    const filePath = path.join(this.outputDir, name);

    // 截图
    const buffer = await this.capture();

    // 写入文件
    await fs.writeFile(filePath, buffer);

    return filePath;
  }

  /**
   * 将 Buffer 转为 Base64 字符串（不含 data URL 前缀）
   * @param buffer PNG 或其他格式的图片 Buffer
   */
  static toBase64(buffer: Buffer): string {
    return buffer.toString('base64');
  }

  /**
   * 从文件路径读取图片并转为 Base64 字符串
   * @param filePath 图片文件路径
   */
  async fileToBase64(filePath: string): Promise<string> {
    const buffer = await fs.readFile(filePath);
    return Screenshot.toBase64(buffer);
  }

  // ── 私有辅助方法 ──────────────────────────────────────────────────────────────

  /**
   * 创建一个最小合法的 1×1 透明 PNG Buffer
   * 该 PNG 是一个合法的文件格式，可以被图像库和浏览器正确解析。
   *
   * PNG 文件结构（字节级）：
   *   - PNG 签名 (8 bytes)
   *   - IHDR 块 (25 bytes): 1×1 像素，8bit RGBA
   *   - IDAT 块 (包含 zlib 压缩的像素数据)
   *   - IEND 块 (12 bytes)
   */
  private static createBlankPng(): Buffer {
    // 这是一个预生成的 1×1 透明 PNG 的 Base64 编码
    // 通过 `python3 -c "import base64; ..."` 预计算得到
    const BLANK_PNG_BASE64 =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    return Buffer.from(BLANK_PNG_BASE64, 'base64');
  }
}
