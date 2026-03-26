# AI App Builder

Turn a single requirement into a runnable app with AI.

[English](./README.md) | [中文](./README_zh.md)

AI App Builder takes a natural-language request and walks through spec generation, task planning, code generation, command execution, self-healing, and UI verification to produce a runnable software project.

## Good Fit For

- Quickly turning a product idea into a working prototype
- Generating an application project directly from a single natural-language requirement
- Automating the full flow from requirement parsing to code generation and build validation

## Example

Give it a requirement such as:

```text
Build a desktop todo app that supports adding, completing, and filtering tasks.
```

AI App Builder will try to:

- Derive a structured app spec and feature list
- Plan the project structure and execution steps
- Generate code and configuration files
- Run build commands
- Self-heal when commands fail
- Verify the result through screenshots

## Core Capabilities

- Parse user requirements into a structured `AppSpec`
- Generate execution steps from templates and LLM output
- Write code, run shell commands, and handle build workflows automatically
- Perform self-healing when commands fail
- Verify UI and output with screenshots
- Support `windows`, `linux`, and `android` platform adapters

## Quick Start

### 1. Install dependencies

```bash
npm install
```

### 2. Configure environment variables

```bash
cp .env.example .env
```

Then fill in `.env`:

```env
ANTHROPIC_API_KEY=your_anthropic_api_key_here
```

### 3. Run in development

```bash
npm run dev
```

### 4. Build and run

```bash
npm run build
npm start
```

## Active Environment Variables

The current codebase explicitly reads these variables:

- `ANTHROPIC_API_KEY`: required, Anthropic API key
- `DEBUG`: optional, enables debug output
- `ANDROID_ROOT`: optional, helps prefer Android platform detection
- `ANDROID_SERIAL`: optional, selects a specific Android device

## Runtime Directories

At runtime, the app stores data under `~/.ai-app-builder/`:

- `~/.ai-app-builder/memory`: memory data
- `~/.ai-app-builder/config/default-templates.json`: template config
- `~/.ai-app-builder/projects`: generated project output

## Common Scripts

```bash
npm run dev
npm run build
npm start
npm test
```

## Project Structure

```text
src/
  core/       Core flow: planning, execution, memory, verification
  llm/        LLM interfaces and shared types
  platform/   Platform adapters
  tools/      Code generation, file operations, command execution, screenshots
config/
  default-templates.json
tests/
```

## Notes For GitHub

- Keep `.env.example`, but never commit a real `.env`
- `node_modules/`, `dist/`, and local runtime artifacts are already ignored
- It is recommended to run a local build check before sharing publicly
- Suggested GitHub description and topics are in `docs/github-metadata.md`
- A first-release checklist is available in `docs/release-checklist.md`
