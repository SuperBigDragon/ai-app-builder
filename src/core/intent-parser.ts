import type { LLMInterface, AppSpec, Feature } from '../llm/anthropic';

// =========== IntentParser：用户意图解析模块 ===========

export class IntentParser {
  constructor(private llm: LLMInterface) {}

  /**
   * 解析用户自然语言输入，返回结构化的 AppSpec
   * @param userInput  用户原始需求描述
   * @param memoryContext 可选的历史上下文摘要（来自 MemoryManager.getWorkingMemory()）
   */
  async parse(userInput: string, memoryContext?: string): Promise<AppSpec> {
    // 构造系统提示词
    const systemPrompt = this.buildSystemPrompt();

    // 构造用户消息：若有历史上下文则附上
    const userMessage = memoryContext
      ? `[历史上下文]\n${memoryContext}\n\n[当前需求]\n${userInput}`
      : userInput;

    // 调用 LLM 生成结构化 AppSpec
    const rawOutput = await this.llm.chat({
      system: systemPrompt,
      messages: [{ role: 'user', content: userMessage }],
    });

    // 从 LLM 输出中提取并解析 JSON
    return this.extractJSON(rawOutput);
  }

  /**
   * 根据 Vision 验证结果的反馈，细化现有 spec
   * @param spec      当前的 AppSpec
   * @param feedback  Vision 验证后给出的反馈（缺失功能、UI 问题等）
   */
  async refineSpec(spec: AppSpec, feedback: string): Promise<AppSpec> {
    const systemPrompt = this.buildSystemPrompt();

    const userMessage = [
      '以下是当前的应用规格（JSON）：',
      '```json',
      JSON.stringify(spec, null, 2),
      '```',
      '',
      '以下是 UI 验证反馈，请根据反馈修订 AppSpec，补充缺失的功能或调整描述：',
      feedback,
      '',
      '请输出修订后的完整 AppSpec JSON（保持原有字段，只新增或修改必要部分）。',
    ].join('\n');

    const rawOutput = await this.llm.chat({
      system: systemPrompt,
      messages: [{ role: 'user', content: userMessage }],
    });

    return this.extractJSON(rawOutput);
  }

  // ------ 私有方法 ------

  /**
   * 构造解析意图的系统提示词
   * 告诉 Claude 如何输出结构化的 AppSpec JSON
   */
  private buildSystemPrompt(): string {
    return `你是一个专业的软件需求分析师。你的任务是将用户的自然语言需求转化为结构化的应用规格（AppSpec）JSON。

## 输出格式要求

请始终输出以下格式的 JSON，包裹在 \`\`\`json ... \`\`\` 代码块中：

\`\`\`json
{
  "app_name": "应用名称（英文，驼峰命名）",
  "display_name": "应用显示名称（中文或英文均可）",
  "description": "一句话描述应用功能",
  "app_type": "electron-react-ts | electron-app | web-app | react-native",
  "platform": "windows | mac | linux | web | android | ios",
  "features": [
    {
      "name": "功能名称（英文，驼峰命名）",
      "description": "功能描述",
      "priority": "high | medium | low",
      "ui_elements": ["按钮", "输入框", "列表", "图表"]
    }
  ],
  "tech_stack": {
    "frontend": "React | Vue | Vanilla | React Native",
    "backend": "Node.js | Python | None",
    "database": "SQLite | PostgreSQL | None",
    "ui_library": "Tailwind | Ant Design | Material UI | None"
  },
  "window_config": {
    "width": 1200,
    "height": 800,
    "title": "窗口标题",
    "resizable": true
  },
  "color_theme": {
    "primary": "#3B82F6",
    "background": "#FFFFFF",
    "text": "#1F2937"
  }
}
\`\`\`

## 推断规则

1. **app_type 选择**：
   - 用户提到"桌面应用"、"Electron"、"客户端"且需要 React → \`electron-react-ts\`
   - 用户提到"桌面应用"但不需要复杂 UI → \`electron-app\`
   - 用户提到"网页"、"Web"、"网站" → \`web-app\`
   - 用户提到"Android"、"iOS"、"手机应用" → \`react-native\`
   - 默认（未明确说明）→ \`electron-react-ts\`

2. **features 提取**：从用户描述中提取所有明确或隐含的功能点，每个功能单独列出。

3. **tech_stack 推断**：根据 app_type 和用户提及的技术自动填充合理默认值。

4. **color_theme**：若用户未指定颜色，使用现代简洁的蓝色主题作为默认值。

## 注意事项

- 输出必须是合法的 JSON，不能有注释
- 所有字段都必须填写，不能为 null 或空字符串
- features 数组至少包含 1 个功能
- 不要添加 AppSpec 格式以外的字段`;
  }

  /**
   * 从 LLM 输出文本中提取 JSON，处理 markdown 代码块包裹的情况
   */
  private extractJSON(text: string): AppSpec {
    // 尝试从 ```json ... ``` 代码块中提取
    const jsonBlockRegex = /```(?:json)?\s*([\s\S]*?)```/;
    const match = text.match(jsonBlockRegex);

    let jsonStr = match ? match[1].trim() : text.trim();

    // 尝试直接解析
    try {
      const parsed = JSON.parse(jsonStr) as AppSpec;
      return this.validateAndFillDefaults(parsed);
    } catch {
      // 如果解析失败，尝试找到第一个 { 到最后一个 } 的内容
      const firstBrace = jsonStr.indexOf('{');
      const lastBrace = jsonStr.lastIndexOf('}');

      if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
        jsonStr = jsonStr.slice(firstBrace, lastBrace + 1);
        try {
          const parsed = JSON.parse(jsonStr) as AppSpec;
          return this.validateAndFillDefaults(parsed);
        } catch (e2) {
          throw new Error(
            `无法从 LLM 输出中解析 AppSpec JSON: ${(e2 as Error).message}\n原始输出:\n${text.slice(0, 500)}`
          );
        }
      }

      throw new Error(`LLM 输出中未找到有效的 JSON 结构\n原始输出:\n${text.slice(0, 500)}`);
    }
  }

  /**
   * 验证 AppSpec 并填充缺失的默认值，确保结构完整
   */
  private validateAndFillDefaults(spec: Partial<AppSpec>): AppSpec {
    // 填充顶层默认值
    const result: AppSpec = {
      app_name: spec.app_name || 'myApp',
      display_name: spec.display_name || spec.app_name || 'My App',
      description: spec.description || '',
      app_type: spec.app_type || 'electron-react-ts',
      platform: spec.platform || 'windows',
      features: Array.isArray(spec.features) && spec.features.length > 0
        ? spec.features.map(f => this.normalizeFeature(f))
        : [{ name: 'main', label: '主功能', type: 'input', description: '主功能', priority: 'high' as const, ui_elements: [] }],
      tech_stack: {
        frontend: spec.tech_stack?.frontend || 'React',
        backend: spec.tech_stack?.backend || 'Node.js',
        database: spec.tech_stack?.database || 'None',
        ui_library: spec.tech_stack?.ui_library || 'Tailwind',
      },
      window_config: {
        width: spec.window_config?.width || 1200,
        height: spec.window_config?.height || 800,
        title: spec.window_config?.title || spec.display_name || 'App',
        resizable: spec.window_config?.resizable !== false,
      },
      color_theme: {
        primary: spec.color_theme?.primary || '#3B82F6',
        background: spec.color_theme?.background || '#FFFFFF',
        text: spec.color_theme?.text || '#1F2937',
      },
    };

    return result;
  }

  /** 规范化单个 Feature 对象，填充缺失字段 */
  private normalizeFeature(f: Partial<Feature>): Feature {
    return {
      name: f.name || 'feature',
      label: f.label || f.name || 'Feature',
      type: f.type || 'input',
      description: f.description || '',
      priority: f.priority || 'medium',
      ui_elements: Array.isArray(f.ui_elements) ? f.ui_elements : [],
    };
  }
}
