import * as path from 'path';
import type { LLMInterface, AppSpec, TaskStep } from '../llm/anthropic';
import { FileOperations } from './file-operations';

// ─── 请求类型 ───────────────────────────────────────────────────────────────

export interface CodeGenRequest {
  step: TaskStep;
  spec: AppSpec;
  projectPath: string;
  /** 已存在的文件内容，提供上下文给 LLM */
  existingFiles?: Record<string, string>;
}

// ─── CodeGenerator：代码生成器 ──────────────────────────────────────────────

/**
 * CodeGenerator 负责调用 LLM 生成各类项目文件，
 * 并通过 FileOperations 写入磁盘。
 */
export class CodeGenerator {
  constructor(
    private llm: LLMInterface,
    private fileOps: FileOperations
  ) {}

  // ── 通用生成入口 ────────────────────────────────────────────────────────────

  /**
   * 根据 TaskStep 生成并写入代码文件
   * @param req CodeGenRequest 包含 step、spec、projectPath 等信息
   * @returns 生成的文件内容字符串
   */
  async generate(req: CodeGenRequest): Promise<string> {
    const { step, spec, projectPath, existingFiles } = req;

    // 1. 构造代码生成规格文本
    const codeSpec = this.buildCodeSpec(step, spec);

    // 2. 如有已存在文件，构造上下文字符串
    let context: string | undefined;
    if (existingFiles && Object.keys(existingFiles).length > 0) {
      const contextParts = Object.entries(existingFiles).map(
        ([filePath, content]) =>
          `// === 文件: ${filePath} ===\n${content}`
      );
      context = contextParts.join('\n\n');
    }

    // 3. 调用 LLM 生成代码
    const generated = await this.llm.generateCode(codeSpec, context);

    // 4. 确定写入路径（优先使用 step.filePath，其次 step.path）
    const targetPath = step.filePath ?? step.path;
    if (targetPath) {
      await this.fileOps.write(targetPath, generated);
    }

    return generated;
  }

  // ── 专项文件生成方法 ─────────────────────────────────────────────────────────

  /**
   * 生成 Electron 项目 package.json
   * 包含完整的依赖声明、脚本命令和 electron-builder 配置
   */
  async generatePackageJson(spec: AppSpec, projectPath: string): Promise<string> {
    const appNameSlug = spec.app_name
      .replace(/([A-Z])/g, '-$1')
      .toLowerCase()
      .replace(/^-/, '');

    const packageJson = {
      name: appNameSlug,
      version: '1.0.0',
      description: spec.description,
      main: 'dist/main/index.js',
      scripts: {
        dev: 'concurrently "vite" "wait-on http://localhost:5173 && electron ."',
        'dev:vite': 'vite',
        'dev:electron': 'electron .',
        build: 'vite build && tsc -p tsconfig.main.json',
        'build:vite': 'vite build',
        'build:ts': 'tsc -p tsconfig.main.json',
        package: 'npm run build && electron-builder',
        'package:win': 'npm run build && electron-builder --win',
        'package:mac': 'npm run build && electron-builder --mac',
        'package:linux': 'npm run build && electron-builder --linux',
      },
      keywords: [],
      author: 'AI App Builder',
      license: 'MIT',
      dependencies: {
        react: '^18.2.0',
        'react-dom': '^18.2.0',
      },
      devDependencies: {
        '@types/react': '^18.2.0',
        '@types/react-dom': '^18.2.0',
        '@types/node': '^20.0.0',
        '@vitejs/plugin-react': '^4.2.0',
        concurrently: '^8.2.0',
        electron: '^28.0.0',
        'electron-builder': '^24.9.0',
        typescript: '^5.3.0',
        vite: '^5.0.0',
        'vite-plugin-electron': '^0.28.0',
        'wait-on': '^7.2.0',
      },
      build: {
        appId: `com.aiappbuilder.${appNameSlug}`,
        productName: spec.display_name,
        directories: {
          output: 'release',
        },
        files: ['dist/**/*', 'package.json'],
        win: {
          target: 'nsis',
          icon: 'assets/icon.ico',
        },
        mac: {
          target: 'dmg',
          icon: 'assets/icon.icns',
        },
        linux: {
          target: 'AppImage',
          icon: 'assets/icon.png',
        },
        nsis: {
          oneClick: false,
          allowToChangeInstallationDirectory: true,
          installerIcon: 'assets/icon.ico',
          uninstallerIcon: 'assets/icon.ico',
        },
      },
    };

    const content = JSON.stringify(packageJson, null, 2);
    const filePath = path.join(projectPath, 'package.json');
    await this.fileOps.write(filePath, content);
    return content;
  }

  /**
   * 生成 tsconfig.json（渲染进程 React TypeScript 配置）
   */
  async generateTsConfig(projectPath: string): Promise<string> {
    const tsConfig = {
      compilerOptions: {
        target: 'ES2020',
        useDefineForClassFields: true,
        lib: ['ES2020', 'DOM', 'DOM.Iterable'],
        module: 'ESNext',
        skipLibCheck: true,
        moduleResolution: 'bundler',
        allowImportingTsExtensions: true,
        resolveJsonModule: true,
        isolatedModules: true,
        noEmit: true,
        jsx: 'react-jsx',
        strict: true,
        noUnusedLocals: false,
        noUnusedParameters: false,
        noFallthroughCasesInSwitch: true,
        baseUrl: '.',
        paths: {
          '@/*': ['src/renderer/*'],
        },
      },
      include: ['src/renderer/**/*', 'src/preload/**/*'],
      exclude: ['node_modules', 'dist', 'release'],
    };

    // 主进程单独的 tsconfig
    const tsConfigMain = {
      compilerOptions: {
        target: 'ES2020',
        module: 'CommonJS',
        lib: ['ES2020'],
        moduleResolution: 'node',
        strict: true,
        esModuleInterop: true,
        skipLibCheck: true,
        outDir: 'dist/main',
        rootDir: 'src/main',
        declaration: true,
      },
      include: ['src/main/**/*', 'src/preload/**/*'],
      exclude: ['node_modules', 'dist', 'release'],
    };

    const content = JSON.stringify(tsConfig, null, 2);
    await this.fileOps.write(path.join(projectPath, 'tsconfig.json'), content);
    await this.fileOps.write(
      path.join(projectPath, 'tsconfig.main.json'),
      JSON.stringify(tsConfigMain, null, 2)
    );
    return content;
  }

  /**
   * 生成 electron-builder.json 独立配置文件
   */
  async generateElectronBuilderConfig(spec: AppSpec, projectPath: string): Promise<string> {
    const appNameSlug = spec.app_name
      .replace(/([A-Z])/g, '-$1')
      .toLowerCase()
      .replace(/^-/, '');

    const config = {
      $schema: 'https://raw.githubusercontent.com/electron-userland/electron-builder/master/packages/app-builder-lib/scheme.json',
      appId: `com.aiappbuilder.${appNameSlug}`,
      productName: spec.display_name,
      copyright: `Copyright © 2026 AI App Builder`,
      directories: {
        output: 'release/${version}',
      },
      files: [
        'dist/**/*',
        'package.json',
        '!**/*.map',
        '!**/node_modules/**',
      ],
      win: {
        target: [{ target: 'nsis', arch: ['x64'] }],
        icon: 'assets/icon.ico',
        requestedExecutionLevel: 'asInvoker',
      },
      nsis: {
        oneClick: false,
        perMachine: false,
        allowElevation: true,
        allowToChangeInstallationDirectory: true,
        deleteAppDataOnUninstall: false,
      },
      mac: {
        target: [{ target: 'dmg', arch: ['x64', 'arm64'] }],
        icon: 'assets/icon.icns',
        category: 'public.app-category.productivity',
      },
      linux: {
        target: [{ target: 'AppImage', arch: ['x64'] }],
        icon: 'assets/icon.png',
        category: 'Utility',
      },
    };

    const content = JSON.stringify(config, null, 2);
    await this.fileOps.write(path.join(projectPath, 'electron-builder.json'), content);
    return content;
  }

  /**
   * 生成 vite.config.ts（Electron + Vite 配置）
   */
  async generateViteConfig(projectPath: string): Promise<string> {
    const content = `import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

// Electron + Vite 配置
// 渲染进程使用 Vite 编译 React，输出到 dist/renderer
export default defineConfig({
  plugins: [react()],
  root: 'src/renderer',
  base: './',
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src/renderer'),
    },
  },
  build: {
    outDir: path.resolve(__dirname, 'dist/renderer'),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        main: path.resolve(__dirname, 'src/renderer/index.html'),
      },
    },
  },
  server: {
    port: 5173,
    strictPort: true,
  },
});
`;
    await this.fileOps.write(path.join(projectPath, 'vite.config.ts'), content);
    return content;
  }

  /**
   * 生成 Electron 主进程 src/main/index.ts
   * 包含 BrowserWindow 创建、IPC 处理、生命周期管理
   */
  async generateElectronMain(spec: AppSpec, projectPath: string): Promise<string> {
    const width = spec.window_config?.width ?? 1200;
    const height = spec.window_config?.height ?? 800;
    const title = spec.window_config?.title ?? spec.display_name;
    const resizable = spec.window_config?.resizable !== false;

    const content = `import { app, BrowserWindow, ipcMain, shell } from 'electron';
import * as path from 'path';
import * as fs from 'fs';

// 开发模式检测
const isDev = !app.isPackaged;

let mainWindow: BrowserWindow | null = null;

/**
 * 创建主窗口
 */
function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: ${width},
    height: ${height},
    minWidth: 800,
    minHeight: 600,
    title: '${title}',
    resizable: ${resizable},
    show: false, // 初始隐藏，等内容加载完再显示，避免白屏闪烁
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,      // 安全：隔离渲染进程和主进程
      nodeIntegration: false,      // 安全：禁用渲染进程的 Node.js 直接访问
      sandbox: false,
    },
    backgroundColor: '${spec.color_theme?.background ?? '#ffffff'}',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
  });

  // 加载渲染进程页面
  if (isDev) {
    // 开发模式：连接 Vite 开发服务器
    mainWindow.loadURL('http://localhost:5173');
    mainWindow.webContents.openDevTools();
  } else {
    // 生产模式：加载编译后的静态文件
    mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));
  }

  // 内容就绪后显示窗口（避免白屏）
  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
    mainWindow?.focus();
  });

  // 阻止导航到外部 URL，在系统浏览器中打开
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// ── 应用生命周期 ──────────────────────────────────────────────────────────────

app.whenReady().then(() => {
  createWindow();

  // macOS：点击 Dock 图标时重新创建窗口
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

// 所有窗口关闭时退出（macOS 除外）
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

// ── IPC 处理器 ────────────────────────────────────────────────────────────────

/**
 * 获取应用版本号
 */
ipcMain.handle('app:getVersion', () => {
  return app.getVersion();
});

/**
 * 获取平台信息
 */
ipcMain.handle('app:getPlatform', () => {
  return process.platform;
});

/**
 * 读取文件（供渲染进程访问本地文件）
 */
ipcMain.handle('fs:readFile', async (_event, filePath: string) => {
  try {
    const content = fs.readFileSync(filePath, 'utf-8');
    return { success: true, content };
  } catch (error) {
    return { success: false, error: (error as Error).message };
  }
});

/**
 * 写入文件
 */
ipcMain.handle('fs:writeFile', async (_event, filePath: string, content: string) => {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, content, 'utf-8');
    return { success: true };
  } catch (error) {
    return { success: false, error: (error as Error).message };
  }
});

/**
 * 在文件管理器中显示文件
 */
ipcMain.handle('shell:showItemInFolder', (_event, filePath: string) => {
  shell.showItemInFolder(filePath);
});

/**
 * 用系统默认程序打开文件
 */
ipcMain.handle('shell:openPath', (_event, filePath: string) => {
  return shell.openPath(filePath);
});
`;

    await this.fileOps.ensureDir(path.join(projectPath, 'src', 'main'));
    await this.fileOps.write(path.join(projectPath, 'src', 'main', 'index.ts'), content);
    return content;
  }

  /**
   * 生成 preload/index.ts（安全桥接主进程与渲染进程）
   */
  async generatePreload(projectPath: string): Promise<string> {
    const content = `import { contextBridge, ipcRenderer } from 'electron';

/**
 * Preload 脚本：通过 contextBridge 安全地将 IPC API 暴露给渲染进程
 * 渲染进程通过 window.electronAPI 调用这些方法
 */
contextBridge.exposeInMainWorld('electronAPI', {
  // 应用信息
  getVersion: (): Promise<string> =>
    ipcRenderer.invoke('app:getVersion'),

  getPlatform: (): Promise<string> =>
    ipcRenderer.invoke('app:getPlatform'),

  // 文件操作
  readFile: (filePath: string): Promise<{ success: boolean; content?: string; error?: string }> =>
    ipcRenderer.invoke('fs:readFile', filePath),

  writeFile: (filePath: string, content: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('fs:writeFile', filePath, content),

  // 系统集成
  showItemInFolder: (filePath: string): Promise<void> =>
    ipcRenderer.invoke('shell:showItemInFolder', filePath),

  openPath: (filePath: string): Promise<string> =>
    ipcRenderer.invoke('shell:openPath', filePath),
});

// TypeScript 类型声明，供渲染进程使用
export type ElectronAPI = {
  getVersion: () => Promise<string>;
  getPlatform: () => Promise<string>;
  readFile: (filePath: string) => Promise<{ success: boolean; content?: string; error?: string }>;
  writeFile: (filePath: string, content: string) => Promise<{ success: boolean; error?: string }>;
  showItemInFolder: (filePath: string) => Promise<void>;
  openPath: (filePath: string) => Promise<string>;
};

declare global {
  interface Window {
    electronAPI: ElectronAPI;
  }
}
`;

    await this.fileOps.ensureDir(path.join(projectPath, 'src', 'preload'));
    await this.fileOps.write(path.join(projectPath, 'src', 'preload', 'index.ts'), content);
    return content;
  }

  /**
   * 生成 renderer/App.tsx（React 核心组件）
   * 根据 AppSpec.features 生成完整的 UI 界面和交互逻辑
   */
  async generateAppTsx(spec: AppSpec, projectPath: string): Promise<string> {
    // 根据功能列表生成对应的状态和 UI 代码
    const primaryColor = spec.color_theme?.primary ?? '#3B82F6';
    const bgColor = spec.color_theme?.background ?? '#FFFFFF';
    const textColor = spec.color_theme?.text ?? '#1F2937';

    // 生成功能组件代码段
    const featureComponents = spec.features
      .map((feature) => this.generateFeatureComponent(feature))
      .join('\n\n');

    // 生成导航项
    const navItems = spec.features
      .map((f, i) => `  { id: '${f.name}', label: '${f.label ?? f.name}', index: ${i} }`)
      .join(',\n');

    // 生成主内容区域的条件渲染
    const contentSwitches = spec.features
      .map(
        (f) =>
          `      {activeTab === '${f.name}' && <${this.toPascalCase(f.name)}Panel />}`
      )
      .join('\n');

    const content = `import React, { useState, useCallback } from 'react';

// ── 样式常量 ─────────────────────────────────────────────────────────────────
const COLORS = {
  primary: '${primaryColor}',
  background: '${bgColor}',
  text: '${textColor}',
  surface: '#F9FAFB',
  border: '#E5E7EB',
  success: '#10B981',
  warning: '#F59E0B',
  danger: '#EF4444',
} as const;

// ── 类型定义 ──────────────────────────────────────────────────────────────────

interface NavItem {
  id: string;
  label: string;
  index: number;
}

// ── 导航项配置 ────────────────────────────────────────────────────────────────
const NAV_ITEMS: NavItem[] = [
${navItems}
];

${featureComponents}

// ── 侧边栏导航组件 ────────────────────────────────────────────────────────────
const Sidebar: React.FC<{
  activeTab: string;
  onTabChange: (tab: string) => void;
}> = ({ activeTab, onTabChange }) => (
  <nav
    style={{
      width: '220px',
      minHeight: '100vh',
      backgroundColor: '#1F2937',
      padding: '20px 0',
      display: 'flex',
      flexDirection: 'column',
    }}
  >
    <div
      style={{
        padding: '0 16px 24px',
        borderBottom: '1px solid #374151',
      }}
    >
      <h1
        style={{
          color: '#FFFFFF',
          fontSize: '18px',
          fontWeight: 700,
          margin: 0,
        }}
      >
        ${spec.display_name}
      </h1>
      <p style={{ color: '#9CA3AF', fontSize: '12px', margin: '4px 0 0' }}>
        ${spec.description.slice(0, 40)}${spec.description.length > 40 ? '...' : ''}
      </p>
    </div>

    <div style={{ padding: '12px 8px', flex: 1 }}>
      {NAV_ITEMS.map((item) => (
        <button
          key={item.id}
          onClick={() => onTabChange(item.id)}
          style={{
            display: 'block',
            width: '100%',
            padding: '10px 12px',
            marginBottom: '4px',
            backgroundColor: activeTab === item.id ? COLORS.primary : 'transparent',
            color: activeTab === item.id ? '#FFFFFF' : '#D1D5DB',
            border: 'none',
            borderRadius: '6px',
            textAlign: 'left',
            cursor: 'pointer',
            fontSize: '14px',
            fontWeight: activeTab === item.id ? 600 : 400,
            transition: 'all 0.15s ease',
          }}
        >
          {item.label}
        </button>
      ))}
    </div>
  </nav>
);

// ── 主应用组件 ────────────────────────────────────────────────────────────────
const App: React.FC = () => {
  const [activeTab, setActiveTab] = useState<string>(NAV_ITEMS[0]?.id ?? '');

  const handleTabChange = useCallback((tab: string) => {
    setActiveTab(tab);
  }, []);

  return (
    <div
      style={{
        display: 'flex',
        minHeight: '100vh',
        backgroundColor: COLORS.background,
        color: COLORS.text,
        fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
      }}
    >
      {/* 侧边导航 */}
      <Sidebar activeTab={activeTab} onTabChange={handleTabChange} />

      {/* 主内容区域 */}
      <main
        style={{
          flex: 1,
          padding: '24px',
          overflow: 'auto',
          backgroundColor: COLORS.surface,
        }}
      >
        {/* 页头 */}
        <div
          style={{
            marginBottom: '24px',
            paddingBottom: '16px',
            borderBottom: \`1px solid \${COLORS.border}\`,
          }}
        >
          <h2
            style={{
              fontSize: '24px',
              fontWeight: 700,
              color: COLORS.text,
              margin: 0,
            }}
          >
            {NAV_ITEMS.find((n) => n.id === activeTab)?.label ?? ''}
          </h2>
        </div>

        {/* 功能内容区域（根据激活 Tab 切换） */}
${contentSwitches}
      </main>
    </div>
  );
};

export default App;
`;

    await this.fileOps.ensureDir(path.join(projectPath, 'src', 'renderer'));
    await this.fileOps.write(path.join(projectPath, 'src', 'renderer', 'App.tsx'), content);
    return content;
  }

  /**
   * 生成 renderer/index.html（渲染进程入口 HTML）
   */
  async generateIndexHtml(spec: AppSpec, projectPath: string): Promise<string> {
    const content = `<!DOCTYPE html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta
      http-equiv="Content-Security-Policy"
      content="default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; font-src 'self' data:;"
    />
    <title>${spec.display_name}</title>
    <style>
      /* 全局重置 */
      *,
      *::before,
      *::after {
        box-sizing: border-box;
        margin: 0;
        padding: 0;
      }

      html,
      body,
      #root {
        height: 100%;
        width: 100%;
      }

      body {
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto,
          'Helvetica Neue', Arial, sans-serif;
        background-color: ${spec.color_theme?.background ?? '#FFFFFF'};
        color: ${spec.color_theme?.text ?? '#1F2937'};
        -webkit-font-smoothing: antialiased;
        -moz-osx-font-smoothing: grayscale;
        overflow: hidden; /* Electron 窗口不需要滚动条 */
      }

      /* 滚动条美化 */
      ::-webkit-scrollbar {
        width: 6px;
        height: 6px;
      }
      ::-webkit-scrollbar-track {
        background: transparent;
      }
      ::-webkit-scrollbar-thumb {
        background-color: #CBD5E1;
        border-radius: 3px;
      }
      ::-webkit-scrollbar-thumb:hover {
        background-color: #94A3B8;
      }
    </style>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="./main.tsx"></script>
  </body>
</html>
`;

    await this.fileOps.ensureDir(path.join(projectPath, 'src', 'renderer'));
    await this.fileOps.write(path.join(projectPath, 'src', 'renderer', 'index.html'), content);
    return content;
  }

  /**
   * 生成 renderer/main.tsx（React 应用入口，挂载 App 组件）
   */
  async generateMainTsx(projectPath: string): Promise<string> {
    const content = `import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';

// React 18 新的挂载 API
const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('找不到 #root 元素，请检查 index.html');
}

const root = ReactDOM.createRoot(rootElement);
root.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
`;

    await this.fileOps.ensureDir(path.join(projectPath, 'src', 'renderer'));
    await this.fileOps.write(path.join(projectPath, 'src', 'renderer', 'main.tsx'), content);
    return content;
  }

  // ── 私有辅助方法 ──────────────────────────────────────────────────────────────

  /**
   * 根据 TaskStep 和 AppSpec 构造代码生成规格文本
   */
  private buildCodeSpec(step: TaskStep, spec: AppSpec): string {
    const parts: string[] = [
      `## 文件生成任务`,
      `**步骤 ID**: ${step.id}`,
      `**文件路径**: ${step.filePath ?? step.path ?? '（未指定）'}`,
      `**任务描述**: ${step.description}`,
      ``,
      `## 应用规格`,
      `- 应用名称: ${spec.display_name} (${spec.app_name})`,
      `- 应用类型: ${spec.app_type}`,
      `- 平台: ${spec.platform}`,
      `- 描述: ${spec.description}`,
      ``,
      `## 功能需求`,
      ...spec.features.map(
        (f) =>
          `- **${f.name}** (${f.priority ?? 'medium'}): ${f.description}`
      ),
      ``,
      `## 技术栈`,
      `- 前端: ${spec.tech_stack?.frontend ?? 'React'}`,
      `- UI 库: ${spec.tech_stack?.ui_library ?? 'Tailwind'}`,
      ``,
      `## 颜色主题`,
      `- 主色: ${spec.color_theme?.primary ?? '#3B82F6'}`,
      `- 背景色: ${spec.color_theme?.background ?? '#FFFFFF'}`,
      ``,
    ];

    // 如果 step 有额外的 AI 提示词，追加到规格末尾
    if (step.aiPrompt) {
      parts.push(`## 额外要求`, step.aiPrompt);
    }

    return parts.join('\n');
  }

  /**
   * 为单个 Feature 生成 React 函数组件代码字符串
   */
  private generateFeatureComponent(feature: { name: string; label?: string; description: string; type?: string; options?: string[]; ui_elements?: string[] }): string {
    const componentName = `${this.toPascalCase(feature.name)}Panel`;
    const uiElements = feature.ui_elements ?? [];

    // 根据 feature.type 或 ui_elements 生成不同的 UI 内容
    const innerContent = this.generateInnerUI(feature, uiElements);

    return `// ── ${feature.label ?? feature.name} 功能面板 ───────────────────────────────
const ${componentName}: React.FC = () => {
  return (
    <div
      style={{
        backgroundColor: '#FFFFFF',
        borderRadius: '8px',
        padding: '24px',
        boxShadow: '0 1px 3px rgba(0,0,0,0.1)',
        border: \`1px solid \${COLORS.border}\`,
      }}
    >
      <h3
        style={{
          fontSize: '18px',
          fontWeight: 600,
          marginBottom: '16px',
          color: COLORS.text,
        }}
      >
        ${feature.label ?? feature.name}
      </h3>
      <p
        style={{
          color: '#6B7280',
          fontSize: '14px',
          marginBottom: '20px',
          lineHeight: '1.5',
        }}
      >
        ${feature.description}
      </p>
${innerContent}
    </div>
  );
};`;
  }

  /**
   * 根据功能描述和 UI 元素列表生成内部 UI 代码
   */
  private generateInnerUI(feature: { name: string; description: string; type?: string; options?: string[] }, uiElements: string[]): string {
    const lines: string[] = [];
    const lowerDesc = feature.description.toLowerCase();
    const lowerElements = uiElements.map((e) => e.toLowerCase());

    // 判断是否需要输入框
    const needsInput =
      lowerElements.some((e) => e.includes('输入') || e.includes('input') || e.includes('text')) ||
      lowerDesc.includes('输入') ||
      lowerDesc.includes('添加') ||
      lowerDesc.includes('创建');

    // 判断是否需要列表
    const needsList =
      lowerElements.some((e) => e.includes('列表') || e.includes('list')) ||
      lowerDesc.includes('列表') ||
      lowerDesc.includes('显示');

    // 判断是否需要按钮
    const needsButton =
      lowerElements.some((e) => e.includes('按钮') || e.includes('button')) ||
      lowerDesc.includes('点击') ||
      lowerDesc.includes('提交') ||
      lowerDesc.includes('执行');

    // 判断是否需要图表
    const needsChart =
      lowerElements.some((e) => e.includes('图表') || e.includes('chart') || e.includes('统计')) ||
      lowerDesc.includes('图表') ||
      lowerDesc.includes('统计') ||
      lowerDesc.includes('可视化');

    if (needsInput) {
      lines.push(`      <div style={{ marginBottom: '16px' }}>
        <InputField
          placeholder="请输入..."
          label="${feature.name} 输入"
          featureName="${feature.name}"
        />
      </div>`);
    }

    if (needsButton) {
      lines.push(`      <div style={{ marginBottom: '16px' }}>
        <ActionButton
          label="执行操作"
          color={COLORS.primary}
          onClick={() => alert('${feature.name} 功能已触发')}
        />
      </div>`);
    }

    if (needsList) {
      lines.push(`      <div>
        <DataList featureName="${feature.name}" />
      </div>`);
    }

    if (needsChart) {
      lines.push(`      <div>
        <ChartPlaceholder title="${feature.name} 统计图" />
      </div>`);
    }

    // 如果没有特定元素，生成通用的状态展示卡
    if (lines.length === 0) {
      lines.push(`      <div
        style={{
          padding: '20px',
          backgroundColor: COLORS.surface,
          borderRadius: '6px',
          border: \`1px dashed \${COLORS.border}\`,
          textAlign: 'center',
          color: '#9CA3AF',
        }}
      >
        <p style={{ fontSize: '14px' }}>${feature.name} 功能区域</p>
      </div>`);
    }

    return lines.join('\n');
  }

  /**
   * 将 camelCase 或 snake_case 转换为 PascalCase
   */
  private toPascalCase(str: string): string {
    return str
      .replace(/[-_](.)/g, (_, c: string) => c.toUpperCase())
      .replace(/^(.)/, (_, c: string) => c.toUpperCase());
  }
}

// ── 通用 UI 子组件（在 App.tsx 文件内使用）──────────────────────────────────

// 以下为 App.tsx 中引用的辅助组件声明，生成时内联到 App.tsx 中
// 这里只是类型记录，实际代码在 generateAppTsx 的模板字符串内

// InputField 组件（generateAppTsx 模板内已包含）
// ActionButton 组件（generateAppTsx 模板内已包含）
// DataList 组件（generateAppTsx 模板内已包含）
// ChartPlaceholder 组件（generateAppTsx 模板内已包含）
