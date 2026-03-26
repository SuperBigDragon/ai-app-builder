import type { LLMInterface, AppSpec } from '../llm/anthropic';
import type { BasePlatformAdapter } from '../platform/base-adapter';
import * as fs from 'fs-extra';
import * as path from 'path';

// =========== 类型定义 ===========

export interface UIComponent {
  type: string;       // 组件类型，如 button、input、list、chart、text 等
  text?: string;      // 组件上显示的文字内容
  color?: string;     // 主色调（如 #3B82F6）
  visible: boolean;   // 是否在截图中可见
}

export interface UIAnalysis {
  components: UIComponent[];
  overallMatch: 'full' | 'partial' | 'none';   // 整体符合程度
  missingFeatures: string[];                    // 需求中有但截图中没有的功能
  extraFeatures: string[];                      // 截图中有但需求中未提及的功能
  description: string;                          // LLM 对截图的自然语言描述
}

// =========== VisionVerifier：视觉验证器 ===========

export class VisionVerifier {
  constructor(
    private llm: LLMInterface,
    private adapter: BasePlatformAdapter
  ) {}

  /**
   * 主验证流程：截图 → Vision 分析 → 比对需求
   * @param spec       应用规格
   * @param maxRetries 最大重试次数（等待应用启动）
   */
  async verify(spec: AppSpec, maxRetries: number = 3): Promise<boolean> {
    let lastAnalysis: UIAnalysis | null = null;

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        console.log(`[VisionVerifier] 第 ${attempt}/${maxRetries} 次截图验证...`);

        const analysis = await this.captureAndAnalyze(spec);
        lastAnalysis = analysis;

        if (analysis.overallMatch === 'full') {
          console.log('[VisionVerifier] 验证通过：UI 完全符合需求');
          return true;
        }

        if (analysis.overallMatch === 'partial') {
          console.log(`[VisionVerifier] 部分匹配，缺失功能: ${analysis.missingFeatures.join(', ')}`);
          // 部分匹配时仍算通过（允许有少量偏差）
          if (analysis.missingFeatures.length <= 1) {
            console.log('[VisionVerifier] 缺失功能不超过1个，视为验证通过');
            return true;
          }
        }

        if (attempt < maxRetries) {
          // 等待 2 秒后重试（可能应用还在启动中）
          await sleep(2000);
        }
      } catch (err) {
        console.warn(`[VisionVerifier] 第 ${attempt} 次验证出错: ${(err as Error).message}`);
        if (attempt < maxRetries) {
          await sleep(2000);
        }
      }
    }

    // 所有重试均未通过
    if (lastAnalysis) {
      console.warn(
        `[VisionVerifier] 验证失败，整体匹配: ${lastAnalysis.overallMatch}，` +
        `缺失功能: ${lastAnalysis.missingFeatures.join(', ')}`
      );
    }
    return false;
  }

  /**
   * 截图并分析 UI，返回 UIAnalysis
   */
  async captureAndAnalyze(spec: AppSpec): Promise<UIAnalysis> {
    // 1. 通过平台适配器截图，返回图片字节数据
    const screenshotBuffer = await this.adapter.takeScreenshot();

    // 2. 将截图转为 base64 字符串
    const base64Image = screenshotBuffer.toString('base64');

    // 3. 构造 Vision 分析提示词
    const verifyPrompt = this.buildVerifyPrompt(spec);

    // 4. 调用 LLM Vision 接口分析截图
    const llmOutput = await this.llm.analyzeImage({
      base64Image,
      mimeType: 'image/png',
      prompt: verifyPrompt,
    });

    // 5. 解析 LLM 返回的分析结果
    const analysis = this.parseAnalysis(llmOutput, spec);

    // 6. 将分析结果与需求比对，补充缺失/多余功能信息
    return this.compareWithSpec(analysis, spec);
  }

  // ------ 私有方法 ------

  /**
   * 构造 Vision 验证提示词，包含需求描述和期望的 JSON 输出格式
   */
  private buildVerifyPrompt(spec: AppSpec): string {
    const featureList = spec.features
      .map(f => `- ${f.name}: ${f.description}（优先级: ${f.priority}）`)
      .join('\n');

    const uiElementList = spec.features
      .flatMap(f => f.ui_elements)
      .filter((v, i, arr) => arr.indexOf(v) === i)  // 去重
      .join('、');

    return [
      `请分析这张应用截图，判断它是否符合以下需求规格：`,
      ``,
      `## 应用名称`,
      spec.display_name,
      ``,
      `## 应用描述`,
      spec.description,
      ``,
      `## 功能需求`,
      featureList,
      ``,
      `## 期望的 UI 元素`,
      uiElementList || '（未指定）',
      ``,
      `## 颜色主题`,
      `主色调: ${spec.color_theme?.primary ?? '默认'}，背景色: ${spec.color_theme?.background ?? '默认'}`,
      ``,
      `---`,
      ``,
      `请以 JSON 格式输出分析结果，包裹在 \`\`\`json ... \`\`\` 中：`,
      ``,
      `\`\`\`json`,
      `{`,
      `  "components": [`,
      `    { "type": "button|input|list|chart|text|...", "text": "按钮文字", "color": "#hex", "visible": true }`,
      `  ],`,
      `  "overallMatch": "full|partial|none",`,
      `  "missingFeatures": ["未找到的功能1", "未找到的功能2"],`,
      `  "extraFeatures": ["截图中存在但需求中未提及的功能"],`,
      `  "description": "对截图 UI 的自然语言描述（100字以内）"`,
      `}`,
      `\`\`\``,
      ``,
      `判断标准：`,
      `- full: 所有高优先级功能都在截图中可见`,
      `- partial: 部分高优先级功能可见，有少量缺失`,
      `- none: 截图与需求严重不符，或截图为空白/错误页面`,
    ].join('\n');
  }

  /**
   * 解析 LLM 的 Vision 分析输出，提取 UIAnalysis 结构
   */
  private parseAnalysis(llmOutput: string, spec: AppSpec): UIAnalysis {
    // 默认失败结果（解析出错时返回）
    const fallback: UIAnalysis = {
      components: [],
      overallMatch: 'none',
      missingFeatures: spec.features.map(f => f.name),
      extraFeatures: [],
      description: '无法解析 LLM 输出',
    };

    // 尝试从代码块中提取 JSON
    const jsonBlockRegex = /```(?:json)?\s*([\s\S]*?)```/;
    const match = llmOutput.match(jsonBlockRegex);
    let jsonStr = match ? match[1].trim() : llmOutput.trim();

    // 如果没有代码块，尝试找 { ... }
    if (!match) {
      const firstBrace = jsonStr.indexOf('{');
      const lastBrace = jsonStr.lastIndexOf('}');
      if (firstBrace !== -1 && lastBrace > firstBrace) {
        jsonStr = jsonStr.slice(firstBrace, lastBrace + 1);
      }
    }

    try {
      const parsed = JSON.parse(jsonStr) as Partial<UIAnalysis>;

      return {
        components: Array.isArray(parsed.components) ? parsed.components : [],
        overallMatch: (['full', 'partial', 'none'] as const).includes(
          parsed.overallMatch as 'full' | 'partial' | 'none'
        )
          ? (parsed.overallMatch as 'full' | 'partial' | 'none')
          : 'none',
        missingFeatures: Array.isArray(parsed.missingFeatures) ? parsed.missingFeatures : [],
        extraFeatures: Array.isArray(parsed.extraFeatures) ? parsed.extraFeatures : [],
        description: typeof parsed.description === 'string' ? parsed.description : '',
      };
    } catch {
      console.warn('[VisionVerifier] 解析 LLM Vision 输出失败，使用默认失败结果');
      return fallback;
    }
  }

  /**
   * 将 LLM 分析结果与 AppSpec 需求进行比对，
   * 补充/修正缺失功能和多余功能列表
   */
  private compareWithSpec(analysis: UIAnalysis, spec: AppSpec): UIAnalysis {
    const highPriorityFeatures = spec.features.filter(f => f.priority === 'high');

    // 从组件列表和描述中检查高优先级功能是否存在
    const foundFeatureNames = new Set<string>();
    const descriptionLower = analysis.description.toLowerCase();

    for (const feature of highPriorityFeatures) {
      const featureNameLower = feature.name.toLowerCase();
      const featureDescLower = feature.description.toLowerCase();

      // 检查描述文字是否提到该功能
      const mentionedInDesc =
        descriptionLower.includes(featureNameLower) ||
        descriptionLower.includes(featureDescLower.split(' ')[0]);

      // 检查已识别的 UI 组件
      const mentionedInComponents = analysis.components.some(
        c =>
          (c.text && c.text.toLowerCase().includes(featureNameLower)) ||
          c.type.toLowerCase().includes(featureNameLower)
      );

      if (mentionedInDesc || mentionedInComponents) {
        foundFeatureNames.add(feature.name);
      }
    }

    // 计算真正缺失的高优先级功能
    const actualMissing = highPriorityFeatures
      .filter(f => !foundFeatureNames.has(f.name))
      .map(f => f.name);

    // 合并 LLM 报告的缺失功能和我们检测到的缺失功能
    const combinedMissing = Array.from(
      new Set([...analysis.missingFeatures, ...actualMissing])
    );

    // 重新评估整体匹配程度
    let overallMatch: 'full' | 'partial' | 'none';
    if (combinedMissing.length === 0) {
      overallMatch = 'full';
    } else if (combinedMissing.length <= Math.ceil(highPriorityFeatures.length / 2)) {
      overallMatch = 'partial';
    } else {
      overallMatch = analysis.overallMatch === 'none' ? 'none' : 'partial';
    }

    return {
      ...analysis,
      missingFeatures: combinedMissing,
      overallMatch,
    };
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}
