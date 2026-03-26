import type { AppSpec, TaskStep, LLMInterface } from '../llm/anthropic';
import * as fs from 'fs-extra';
import * as path from 'path';

// =========== 模板配置类型 ===========

interface TemplateConfig {
  name: string;
  steps: string[];
  dependencies: string[];
  scripts: Record<string, string>;
}

// =========== TaskPlanner：任务规划器 ===========

export class TaskPlanner {
  private templates: Record<string, TemplateConfig> = {};

  constructor(private llm: LLMInterface, private templatesPath: string) {
    // 加载 config/default-templates.json
    this.loadTemplates();
  }

  /**
   * 从文件加载模板配置
   */
  private loadTemplates(): void {
    try {
      if (fs.existsSync(this.templatesPath)) {
        this.templates = fs.readJsonSync(this.templatesPath) as Record<string, TemplateConfig>;
      } else {
        // 没有模板文件时使用内置默认值
        this.templates = this.getBuiltinTemplates();
      }
    } catch (err) {
      console.warn(`[TaskPlanner] 无法加载模板文件 ${this.templatesPath}，使用内置模板: ${(err as Error).message}`);
      this.templates = this.getBuiltinTemplates();
    }
  }

  /**
   * 内置默认模板（当模板文件不存在时使用）
   */
  private getBuiltinTemplates(): Record<string, TemplateConfig> {
    return {
      'electron-react-ts': {
        name: 'Electron + React + TypeScript',
        steps: ['创建项目', '安装 Electron', '编写主进程', '编写渲染进程', '安装依赖', '构建', '打包'],
        dependencies: ['electron', 'react', 'react-dom', 'typescript', 'vite', 'electron-builder'],
        scripts: {
          dev: 'vite',
          build: 'tsc && vite build',
          package: 'electron-builder',
        },
      },
      'electron-app': {
        name: '纯 Electron 应用',
        steps: ['创建项目', '安装 Electron', '编写主进程', '编写渲染进程', '安装依赖', '构建', '打包'],
        dependencies: ['electron', 'electron-builder'],
        scripts: {
          start: 'electron .',
          package: 'electron-builder',
        },
      },
      'web-app': {
        name: 'Web 应用',
        steps: ['创建项目', '安装依赖', '编写代码', '配置路由', '构建', '打包'],
        dependencies: ['react', 'react-dom', 'typescript', 'vite'],
        scripts: {
          dev: 'vite',
          build: 'tsc && vite build',
        },
      },
      'react-native': {
        name: 'React Native Android 应用',
        steps: ['创建项目', '配置 Gradle', '编写 UI', '编写逻辑', '构建 APK'],
        dependencies: ['react-native', '@react-native-community/cli'],
        scripts: {
          android: 'react-native run-android',
          build: 'cd android && ./gradlew assembleRelease',
        },
      },
    };
  }

  /**
   * 根据 AppSpec 生成完整的任务步骤列表
   * 流程：选择模板 → 生成基础步骤 → LLM 补充特定步骤细节
   */
  async plan(spec: AppSpec, projectPath: string): Promise<TaskStep[]> {
    // 1. 根据 spec.app_type 选择模板，找不到则用 electron-react-ts 作为默认
    const template = this.templates[spec.app_type] ?? this.templates['electron-react-ts'];

    // 2. 根据模板生成基础任务步骤序列
    const baseTasks = this.buildTasksFromTemplate(spec, projectPath, template);

    // 3. 使用 LLM 补充与特定业务功能相关的文件生成步骤
    const featureTasks = await this.generateFeatureTasks(spec, projectPath);

    // 4. 将功能步骤插入到 "安装依赖" 步骤之前
    const installIndex = baseTasks.findIndex(t => t.type === 'shell' && t.command?.includes('npm install'));
    const insertAt = installIndex > 0 ? installIndex : baseTasks.length;

    const allTasks: TaskStep[] = [
      ...baseTasks.slice(0, insertAt),
      ...featureTasks,
      ...baseTasks.slice(insertAt),
    ];

    // 5. 为每个步骤分配 id（按序号）
    return allTasks.map((t, idx) => ({
      ...t,
      id: t.id || `step_${String(idx + 1).padStart(3, '0')}`,
    }));
  }

  /**
   * 根据模板生成基础任务步骤：包括脚手架文件写入、安装、构建、打包、检查点
   */
  private buildTasksFromTemplate(
    spec: AppSpec,
    projectPath: string,
    template: TemplateConfig
  ): TaskStep[] {
    const tasks: TaskStep[] = [];

    // ---- 步骤1：创建项目目录 ----
    tasks.push({
      id: 'step_init',
      type: 'shell',
      description: `创建项目目录: ${projectPath}`,
      command: `mkdir -p "${projectPath}"`,
      workingDir: path.dirname(projectPath),
    });

    // ---- 步骤2：写入 package.json ----
    tasks.push({
      id: 'step_pkg_json',
      type: 'write_file',
      description: '生成 package.json',
      filePath: path.join(projectPath, 'package.json'),
      content: JSON.stringify(
        {
          name: spec.app_name.toLowerCase().replace(/\s+/g, '-'),
          version: '1.0.0',
          description: spec.description,
          main: this.getMainEntry(spec.app_type),
          scripts: template.scripts,
          dependencies: {},
          devDependencies: {},
        },
        null,
        2
      ),
    });

    // ---- 步骤3：写入 tsconfig.json（仅 TypeScript 项目）----
    if (spec.app_type.includes('ts') || spec.app_type === 'electron-react-ts') {
      tasks.push({
        id: 'step_tsconfig',
        type: 'write_file',
        description: '生成 tsconfig.json',
        filePath: path.join(projectPath, 'tsconfig.json'),
        content: JSON.stringify(
          {
            compilerOptions: {
              target: 'ES2020',
              module: spec.app_type.startsWith('electron') ? 'commonjs' : 'ESNext',
              lib: ['ES2020', 'DOM'],
              jsx: 'react-jsx',
              strict: true,
              esModuleInterop: true,
              skipLibCheck: true,
              outDir: './dist',
              rootDir: './src',
            },
            include: ['src/**/*'],
            exclude: ['node_modules', 'dist'],
          },
          null,
          2
        ),
      });
    }

    // ---- 步骤4：写入 Vite 配置（React 项目）----
    if (spec.app_type === 'electron-react-ts' || spec.app_type === 'web-app') {
      tasks.push({
        id: 'step_vite_config',
        type: 'write_file',
        description: '生成 vite.config.ts',
        filePath: path.join(projectPath, 'vite.config.ts'),
        // 内容由 LLM 在 write_file 执行时动态生成，这里留空作为占位
        content: '',
        useAI: true,   // 标记此文件内容需要由 AI 生成
        aiPrompt: `根据以下 AppSpec 生成 vite.config.ts 配置文件：\n${JSON.stringify(spec, null, 2)}`,
      });
    }

    // ---- 步骤5：写入 Electron 主进程（Electron 项目）----
    if (spec.app_type.startsWith('electron')) {
      tasks.push({
        id: 'step_main_process',
        type: 'write_file',
        description: '生成 Electron 主进程 src/main.ts',
        filePath: path.join(projectPath, 'src', 'main.ts'),
        content: '',
        useAI: true,
        aiPrompt: `根据以下 AppSpec 生成 Electron 主进程代码（src/main.ts），包含 BrowserWindow 创建、窗口配置（宽${spec.window_config?.width ?? 1200}x高${spec.window_config?.height ?? 800}）：\n${JSON.stringify(spec, null, 2)}`,
      });
    }

    // ---- 步骤6：写入渲染进程入口 index.html ----
    tasks.push({
      id: 'step_index_html',
      type: 'write_file',
      description: '生成 index.html',
      filePath: path.join(projectPath, 'index.html'),
      content: '',
      useAI: true,
      aiPrompt: `生成 index.html，应用标题: ${spec.display_name}，引用 src/renderer/index.tsx 入口`,
    });

    // ---- 步骤7：写入 React 入口文件 ----
    if (spec.app_type === 'electron-react-ts' || spec.app_type === 'web-app') {
      tasks.push({
        id: 'step_renderer_entry',
        type: 'write_file',
        description: '生成 React 渲染进程入口 src/renderer/index.tsx',
        filePath: path.join(projectPath, 'src', 'renderer', 'index.tsx'),
        content: '',
        useAI: true,
        aiPrompt: `生成 React 应用入口文件（src/renderer/index.tsx），挂载到 #root 节点，引入 App 组件`,
      });
    }

    // ---- 步骤8：创建记忆检查点（预初始化）----
    tasks.push({
      id: 'step_checkpoint_init',
      type: 'checkpoint',
      description: '创建初始化检查点（脚手架完成前）',
      filePath: projectPath,
    });

    // ---- 步骤9：安装依赖 ----
    tasks.push({
      id: 'step_npm_install',
      type: 'shell',
      description: '安装项目依赖 npm install',
      command: `npm install ${template.dependencies.join(' ')} --save && npm install typescript ts-node @types/node --save-dev`,
      workingDir: projectPath,
    });

    // ---- 步骤10：构建项目 ----
    const buildScript = template.scripts['build'] ?? 'npm run build';
    tasks.push({
      id: 'step_build',
      type: 'shell',
      description: '构建项目',
      command: `npm run build`,
      workingDir: projectPath,
    });

    // ---- 步骤11：视觉验证截图 ----
    tasks.push({
      id: 'step_verify',
      type: 'verify',
      description: 'UI 视觉验证：截图并比对需求',
      filePath: projectPath,
    });

    // ---- 步骤12：打包应用 ----
    if (template.scripts['package']) {
      tasks.push({
        id: 'step_package',
        type: 'package',
        description: '打包应用',
        command: 'npm run package',
        workingDir: projectPath,
      });
    }

    // ---- 步骤13：最终检查点 ----
    tasks.push({
      id: 'step_checkpoint_final',
      type: 'checkpoint',
      description: '创建最终检查点（构建完成）',
      filePath: projectPath,
    });

    return tasks;
  }

  /**
   * 通过 LLM 为 spec.features 中的每个功能生成专用的文件写入步骤
   */
  private async generateFeatureTasks(spec: AppSpec, projectPath: string): Promise<TaskStep[]> {
    if (!spec.features || spec.features.length === 0) return [];

    const prompt = [
      '你是一个 TypeScript/React 前端开发专家。',
      '给定以下应用规格，请列出需要生成的源代码文件清单（只列出业务功能相关的组件/模块文件，不包括 package.json、tsconfig.json、index.html、main.ts 等配置文件）。',
      '',
      '应用规格：',
      JSON.stringify(spec, null, 2),
      '',
      '项目路径：' + projectPath,
      '',
      '请以 JSON 数组格式输出，每项包含：',
      '- filePath: 完整文件路径',
      '- description: 该文件的功能描述',
      '- aiPrompt: 生成该文件内容的提示词',
      '',
      '示例：',
      '```json',
      '[',
      '  {',
      '    "filePath": "/path/to/project/src/renderer/components/TodoList.tsx",',
      '    "description": "待办事项列表组件",',
      '    "aiPrompt": "生成 TodoList React 组件，支持添加、删除、标记完成"',
      '  }',
      ']',
      '```',
    ].join('\n');

    let rawOutput: string;
    try {
      rawOutput = await this.llm.chat({
        system: '你是一个代码文件规划专家，只输出 JSON 数组，不输出其他内容。',
        messages: [{ role: 'user', content: prompt }],
      });
    } catch (err) {
      console.warn('[TaskPlanner] LLM 生成功能步骤失败，跳过:', (err as Error).message);
      return [];
    }

    // 解析 LLM 返回的 JSON 数组
    let fileList: Array<{ filePath: string; description: string; aiPrompt: string }> = [];
    try {
      const jsonMatch = rawOutput.match(/```(?:json)?\s*([\s\S]*?)```/);
      const jsonStr = jsonMatch ? jsonMatch[1].trim() : rawOutput.trim();
      const firstBracket = jsonStr.indexOf('[');
      const lastBracket = jsonStr.lastIndexOf(']');
      if (firstBracket !== -1 && lastBracket > firstBracket) {
        fileList = JSON.parse(jsonStr.slice(firstBracket, lastBracket + 1));
      }
    } catch {
      console.warn('[TaskPlanner] 解析 LLM 功能文件清单失败，跳过特定功能步骤');
      return [];
    }

    // 将文件清单转为 write_file 任务步骤
    return fileList.map((item, idx) => ({
      id: `step_feature_${String(idx + 1).padStart(3, '0')}`,
      type: 'write_file' as const,
      description: item.description,
      filePath: item.filePath,
      content: '',          // 内容由 ExecutionEngine 通过 AI 生成
      useAI: true,
      aiPrompt: item.aiPrompt,
    }));
  }

  /**
   * 根据 app_type 决定 package.json 的 main 字段入口
   */
  private getMainEntry(appType: string): string {
    switch (appType) {
      case 'electron-react-ts':
      case 'electron-app':
        return 'dist/main.js';
      case 'web-app':
        return 'dist/index.js';
      case 'react-native':
        return 'index.js';
      default:
        return 'dist/main.js';
    }
  }
}
