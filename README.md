# AI App Builder

把一句需求变成可运行应用的 AI 开发工具。

它会从自然语言需求出发，完成应用规格解析、任务规划、代码生成、命令执行、自愈修复与界面验证，最终产出可运行的软件项目。

## 核心能力

- 将用户需求解析为结构化 `AppSpec`
- 基于模板和 LLM 生成执行步骤
- 自动写入代码、执行 shell 命令并处理构建流程
- 在命令失败时进行自愈修复
- 通过截图进行 UI / 结果校验
- 支持 `windows`、`linux`、`android` 平台适配

## 快速开始

### 1. 安装依赖

```bash
npm install
```

### 2. 配置环境变量

```bash
cp .env.example .env
```

然后在 `.env` 中填写：

```env
ANTHROPIC_API_KEY=your_anthropic_api_key_here
```

### 3. 开发运行

```bash
npm run dev
```

### 4. 构建并运行

```bash
npm run build
npm start
```

## 当前实际生效的环境变量

当前代码中明确读取的变量如下：

- `ANTHROPIC_API_KEY`: 必填，Anthropic API Key
- `DEBUG`: 可选，开启调试输出
- `ANDROID_ROOT`: 可选，用于优先识别 Android 平台
- `ANDROID_SERIAL`: 可选，指定 Android 设备序列号

## 运行时目录

程序运行时会在用户目录下使用 `~/.ai-app-builder/` 存放数据：

- `~/.ai-app-builder/memory`: 记忆数据
- `~/.ai-app-builder/config/default-templates.json`: 模板配置
- `~/.ai-app-builder/projects`: 生成项目输出目录

## 常用脚本

```bash
npm run dev
npm run build
npm start
npm test
```

## 项目结构

```text
src/
  core/       核心流程：规划、执行、记忆、验证
  llm/        LLM 接口与结构定义
  platform/   平台适配层
  tools/      代码生成、文件操作、命令执行、截图等工具
config/
  default-templates.json
tests/
```

## GitHub 发布建议

- 保留 `.env.example`，不要提交真实 `.env`
- `node_modules/`、`dist/`、本地运行产物已通过 `.gitignore` 排除
- 首次推送前建议先完成一次本地构建验证
