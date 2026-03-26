# AI App Builder

把一句需求变成可运行应用的 AI 开发工具。

[English](./README.md) | [中文](./README_zh.md)

AI App Builder 会从自然语言需求出发，完成应用规格解析、任务规划、代码生成、命令执行、自愈修复与界面验证，最终产出可运行的软件项目。

## 适合什么场景

- 想快速把产品想法变成可运行原型
- 想从一句自然语言需求直接生成应用项目
- 想把“需求解析 → 代码生成 → 构建验证”串成一条自动化流程

## 示例

输入一句需求：

```text
做一个支持任务添加、完成和筛选的桌面待办事项应用
```

AI App Builder 会尝试自动完成：

- 解析结构化应用规格与功能列表
- 规划项目结构和执行步骤
- 生成代码和配置文件
- 执行构建命令
- 在失败时进行自愈修复
- 通过截图验证结果界面

## 核心能力

- 将用户需求解析为结构化 `AppSpec`
- 基于模板和 LLM 结果生成执行步骤
- 自动写入代码、执行 shell 命令并处理构建流程
- 在命令失败时进行自愈修复
- 通过截图验证 UI 和输出结果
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

当前代码中明确读取这些变量：

- `ANTHROPIC_API_KEY`：必填，Anthropic API Key
- `DEBUG`：可选，开启调试输出
- `ANDROID_ROOT`：可选，用于优先识别 Android 平台
- `ANDROID_SERIAL`：可选，指定 Android 设备

## 运行时目录

运行时，程序会把数据存放在 `~/.ai-app-builder/` 下：

- `~/.ai-app-builder/memory`：记忆数据
- `~/.ai-app-builder/config/default-templates.json`：模板配置
- `~/.ai-app-builder/projects`：生成项目输出目录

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
  llm/        LLM 接口与共享类型
  platform/   平台适配层
  tools/      代码生成、文件操作、命令执行、截图等工具
config/
  default-templates.json
tests/
```

## GitHub 说明

- 保留 `.env.example`，不要提交真实 `.env`
- `node_modules/`、`dist/` 和本地运行产物都已加入忽略
- 对外分享前，建议先完成一次本地构建验证
- GitHub 仓库描述和 Topics 建议见 `docs/github-metadata.md`
- 首个版本发布前可先检查 `docs/release-checklist.md`
