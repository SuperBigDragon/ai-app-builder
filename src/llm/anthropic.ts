import Anthropic from '@anthropic-ai/sdk';

// ─── Type Definitions ────────────────────────────────────────────────────────

/** A single UI / functional feature within an application. */
export interface Feature {
  /** Camel-case identifier, e.g. "todoList" */
  name: string;
  /** Human-readable label shown in the UI */
  label: string;
  /** One-sentence description of what the feature does */
  description: string;
  /** Component type, e.g. "button", "text_input", "list", "chart" */
  type: string;
  /** Allowed value options (for select / radio widgets) */
  options?: string[];
  /** Default selected value */
  default?: string;
  /** Priority determines verification criticality */
  priority?: 'high' | 'medium' | 'low';
  /** Named UI elements inside this feature */
  ui_elements?: string[];
}

/** Structured specification for an application to be built. */
export interface AppSpec {
  /** Camel-case code name, e.g. "weatherApp" */
  app_name: string;
  /** Human-readable display name, e.g. "Weather App" */
  display_name: string;
  /** One-sentence description of the application */
  description: string;
  /**
   * Application type / template:
   *   "electron-react-ts" | "electron-app" | "web-app" | "react-native"
   */
  app_type: string;
  /** Target platform: "windows" | "linux" | "android" | "web" | "mac" | "ios" */
  platform: string;
  /** List of features the application must implement */
  features: Feature[];
  /**
   * Technology stack split by layer.
   * Stored as a Record so callers can freely access named keys without
   * hitting TypeScript strict-mode errors.
   */
  tech_stack?: {
    frontend?: string;
    backend?: string;
    database?: string;
    ui_library?: string;
    [key: string]: string | undefined;
  };
  /** Electron BrowserWindow configuration */
  window_config?: {
    width?: number;
    height?: number;
    title?: string;
    resizable?: boolean;
    [key: string]: number | string | boolean | undefined;
  };
  /** Color palette */
  color_theme?: {
    primary?: string;
    background?: string;
    text?: string;
    [key: string]: string | undefined;
  };
  /** Catch-all for extra UI preferences */
  ui_preferences?: Record<string, string>;
}

/** A single step in the build / delivery pipeline. */
export interface TaskStep {
  /** Unique step identifier, e.g. "step_001" */
  id: string;
  /** Determines which handler in ExecutionEngine processes this step */
  type: 'write_file' | 'shell' | 'verify' | 'package' | 'checkpoint';
  /** Human-readable description shown in progress output */
  description: string;

  // ── write_file fields ──────────────────────────────────────────────────────
  /** Absolute path of the file to write (write_file steps) */
  filePath?: string;
  /** File content to write directly (if useAI is false or undefined) */
  content?: string;
  /** When true, ExecutionEngine asks the LLM to generate the file content */
  useAI?: boolean;
  /** Prompt sent to the LLM when useAI is true */
  aiPrompt?: string;

  // ── shell / package fields ─────────────────────────────────────────────────
  /** Shell command to execute */
  command?: string;
  /** Working directory for shell commands (defaults to projectPath) */
  workingDir?: string;

  // ── verify / checkpoint fields ─────────────────────────────────────────────
  /** Additional specification text used by verify steps */
  spec?: string;

  // ── dependency ordering ────────────────────────────────────────────────────
  /** IDs of steps that must complete before this one can run */
  dependencies?: string[];

  // ── legacy path alias kept for compatibility ───────────────────────────────
  /** Alias for filePath – older step builders may set this instead */
  path?: string;
}

/** A single turn in a multi-round conversation. */
export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

// ─── LLM Interface ───────────────────────────────────────────────────────────

/** Return type for fixError — describes which files to patch and optionally an alternative retry command */
export interface FixPlan {
  filesToModify: Array<{ path: string; newContent: string }>;
  retryCommand?: string;
}

export interface LLMInterface {
  generateCode(
    spec: string | { prompt: string; spec: AppSpec; filePath: string },
    context?: string,
  ): Promise<string>;
  fixError(
    errorMsg:
      | string
      | {
          errorOutput: string;
          command: string;
          projectPath: string;
          spec: AppSpec;
          hint?: string;
        },
    context?: string,
  ): Promise<FixPlan>;
  parseIntent(userInput: string): Promise<AppSpec>;
  planTasks(spec: AppSpec, projectPath?: string): Promise<TaskStep[]>;
  analyzeImage(
    base64ImageOrOptions:
      | string
      | { base64Image: string; mimeType?: string; prompt?: string },
    prompt?: string,
  ): Promise<string>;
  chat(
    messagesOrOptions:
      | ChatMessage[]
      | { messages: ChatMessage[]; system?: string },
  ): Promise<string>;
}

// ─── Tool Definitions ────────────────────────────────────────────────────────

const TOOLS: Anthropic.Tool[] = [
  {
    name: 'write_file',
    description: 'Write content to a file at the specified path.',
    input_schema: {
      type: 'object' as const,
      properties: {
        path: { type: 'string', description: 'Absolute or relative file path' },
        content: { type: 'string', description: 'File content to write' },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'shell',
    description: 'Execute a shell command and return its output.',
    input_schema: {
      type: 'object' as const,
      properties: {
        command: { type: 'string', description: 'Shell command to execute' },
        cwd: { type: 'string', description: 'Working directory (optional)' },
      },
      required: ['command'],
    },
  },
  {
    name: 'understand_image',
    description: 'Analyze a base64-encoded image and return a UI description.',
    input_schema: {
      type: 'object' as const,
      properties: {
        image_base64: { type: 'string', description: 'Base64-encoded image data' },
        media_type: {
          type: 'string',
          enum: ['image/jpeg', 'image/png', 'image/gif', 'image/webp'],
          description: 'MIME type of the image',
        },
        prompt: { type: 'string', description: 'Analysis instructions' },
      },
      required: ['image_base64', 'media_type'],
    },
  },
  {
    name: 'start_process',
    description: 'Start an application or process.',
    input_schema: {
      type: 'object' as const,
      properties: {
        path: { type: 'string', description: 'Executable path' },
        args: {
          type: 'array',
          items: { type: 'string' },
          description: 'Command-line arguments',
        },
      },
      required: ['path'],
    },
  },
  {
    name: 'compress_files',
    description: 'Compress a directory or set of files into an archive.',
    input_schema: {
      type: 'object' as const,
      properties: {
        source: { type: 'string', description: 'Source directory or file path' },
        destination: { type: 'string', description: 'Output archive path' },
        format: {
          type: 'string',
          enum: ['zip', 'tar.gz'],
          description: 'Archive format',
        },
      },
      required: ['source', 'destination'],
    },
  },
  {
    name: 'checkpoint',
    description: 'Save a progress checkpoint with a label and optional metadata.',
    input_schema: {
      type: 'object' as const,
      properties: {
        label: { type: 'string', description: 'Checkpoint label/name' },
        data: {
          type: 'object',
          description: 'Optional metadata to save with the checkpoint',
        },
      },
      required: ['label'],
    },
  },
];

// ─── AnthropicLLM Implementation ─────────────────────────────────────────────

export class AnthropicLLM implements LLMInterface {
  private client: Anthropic;
  private model: string;

  constructor(apiKey?: string, model = 'claude-opus-4-6') {
    const key = apiKey ?? process.env.ANTHROPIC_API_KEY;
    if (!key) {
      throw new Error(
        'ANTHROPIC_API_KEY is not set. Provide it via the constructor or environment variable.',
      );
    }
    this.client = new Anthropic({ apiKey: key });
    this.model = model;
  }

  // ── Private helpers ────────────────────────────────────────────────────────

  /**
   * Core streaming completion helper with adaptive thinking enabled.
   * Concatenates all text deltas from the stream and returns the result.
   */
  private async complete(
    messages: Anthropic.MessageParam[],
    systemPrompt?: string,
    useTools = false,
  ): Promise<string> {
    // Build the base params object; cast to `any` for the thinking field because
    // the SDK typings only expose "enabled" / "disabled" — "adaptive" is a valid
    // API value that the type definitions haven't caught up with yet.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const params: any = {
      model: this.model,
      max_tokens: 16000,
      thinking: { type: 'adaptive' },
      messages,
      stream: true,
    };

    if (systemPrompt) params.system = systemPrompt;
    if (useTools) params.tools = TOOLS;

    const stream = await this.client.messages.stream(
      params as Anthropic.MessageCreateParamsStreaming,
    );

    let result = '';
    for await (const event of stream) {
      if (
        event.type === 'content_block_delta' &&
        event.delta.type === 'text_delta'
      ) {
        result += event.delta.text;
      }
    }
    return result.trim();
  }

  /**
   * Extract the first fenced code block from a model response,
   * or return the full text if no fence is present.
   */
  private extractCodeBlock(text: string): string {
    const fence = text.match(/```(?:\w+)?\n([\s\S]*?)```/);
    return fence ? fence[1].trim() : text.trim();
  }

  /**
   * Parse JSON from a model response that may be wrapped in a code fence.
   */
  private parseJSON<T>(text: string): T {
    const raw = this.extractCodeBlock(text);
    const jsonStart = raw.includes('{') ? raw.indexOf('{') : raw.indexOf('[');
    const jsonEnd =
      raw.lastIndexOf('}') !== -1
        ? raw.lastIndexOf('}')
        : raw.lastIndexOf(']');

    if (jsonStart === -1 || jsonEnd === -1) {
      throw new Error(`Could not locate JSON in model response:\n${text}`);
    }
    return JSON.parse(raw.slice(jsonStart, jsonEnd + 1)) as T;
  }

  // ── Public interface ───────────────────────────────────────────────────────

  /**
   * Generate complete source code for the given specification.
   */
  async generateCode(
    spec:
      | string
      | { prompt: string; spec: AppSpec; filePath: string },
    context?: string,
  ): Promise<string> {
    const system = [
      'You are an expert software engineer.',
      'Generate complete, production-ready code based on the provided specification.',
      'Return ONLY the code inside a single fenced code block.',
      'Do not add explanations outside the code block.',
    ].join('\n');

    const specText =
      typeof spec === 'string'
        ? spec
        : `File: ${spec.filePath}\n\nPrompt: ${spec.prompt}\n\nApp Spec:\n${JSON.stringify(spec.spec, null, 2)}`;

    const userContent = context
      ? `## Context\n${context}\n\n## Specification\n${specText}`
      : `## Specification\n${specText}`;

    const text = await this.complete(
      [{ role: 'user', content: userContent }],
      system,
    );
    return this.extractCodeBlock(text);
  }

  /**
   * Fix a build/runtime error and return the corrected complete code.
   * Accepts either a plain string error message or a structured object;
   * both are serialised into the prompt.
   */
  async fixError(
    errorMsg:
      | string
      | {
          errorOutput: string;
          command: string;
          projectPath: string;
          spec: AppSpec;
          hint?: string;
        },
    context?: string,
  ): Promise<FixPlan> {
    const system = [
      'You are an expert debugger.',
      'Analyze the error and return a JSON fix plan with this exact shape:',
      '{ "filesToModify": [{ "path": "...", "newContent": "..." }], "retryCommand": "optional override" }',
      'Return ONLY the JSON object wrapped in a ```json code block.',
    ].join('\n');

    const errorText =
      typeof errorMsg === 'string'
        ? errorMsg
        : JSON.stringify(errorMsg, null, 2);

    const userContent = context
      ? `## Error\n${errorText}\n\n## Code Context\n${context}`
      : `## Error\n${errorText}`;

    const text = await this.complete(
      [{ role: 'user', content: userContent }],
      system,
    );

    try {
      return this.parseJSON<FixPlan>(text);
    } catch {
      // Fallback: return empty fix plan
      return { filesToModify: [] };
    }
  }

  /**
   * Parse a natural-language user request into a structured AppSpec.
   */
  async parseIntent(userInput: string): Promise<AppSpec> {
    const system = [
      'You are a requirements analyst.',
      'Parse the user request and output a JSON object matching the AppSpec schema.',
      'Return ONLY the JSON object wrapped in a ```json code block.',
    ].join('\n');

    const text = await this.complete(
      [{ role: 'user', content: userInput }],
      system,
    );
    return this.parseJSON<AppSpec>(text);
  }

  /**
   * Decompose an AppSpec into an ordered list of TaskSteps.
   */
  async planTasks(spec: AppSpec): Promise<TaskStep[]> {
    const system = [
      'You are a senior software architect.',
      'Given an AppSpec, produce an ordered JSON array of TaskStep objects.',
      'Return ONLY the JSON array wrapped in a ```json code block.',
    ].join('\n');

    const text = await this.complete(
      [
        {
          role: 'user',
          content: `Plan the build tasks for:\n\`\`\`json\n${JSON.stringify(spec, null, 2)}\n\`\`\``,
        },
      ],
      system,
    );
    return this.parseJSON<TaskStep[]>(text);
  }

  /**
   * Send a screenshot (base64) to Claude Vision and get a UI analysis.
   * Accepts either a plain base64 string or a structured object containing
   * { base64Image, mimeType, prompt } (used by VisionVerifier).
   */
  async analyzeImage(
    base64ImageOrOptions:
      | string
      | { base64Image: string; mimeType?: string; prompt?: string },
    prompt = '',
  ): Promise<string> {
    let base64Image: string;
    let mediaType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp' =
      'image/png';
    let analysisPrompt = prompt;

    if (typeof base64ImageOrOptions === 'string') {
      base64Image = base64ImageOrOptions;
    } else {
      base64Image = base64ImageOrOptions.base64Image;
      analysisPrompt = base64ImageOrOptions.prompt ?? prompt;
      const mt = base64ImageOrOptions.mimeType ?? 'image/png';
      if (
        mt === 'image/png' ||
        mt === 'image/jpeg' ||
        mt === 'image/gif' ||
        mt === 'image/webp'
      ) {
        mediaType = mt;
      }
    }

    // Auto-detect media type from base64 header if not already set
    if (mediaType === 'image/png') {
      if (base64Image.startsWith('/9j/')) mediaType = 'image/jpeg';
      else if (base64Image.startsWith('R0lGOD')) mediaType = 'image/gif';
      else if (base64Image.startsWith('UklGR')) mediaType = 'image/webp';
    }

    const messages: Anthropic.MessageParam[] = [
      {
        role: 'user',
        content: [
          {
            type: 'image',
            source: {
              type: 'base64',
              media_type: mediaType,
              data: base64Image,
            },
          },
          {
            type: 'text',
            text: analysisPrompt || 'Describe this UI screenshot in detail.',
          },
        ],
      },
    ];

    const system =
      'You are a UI/UX analyst. Describe the interface in detail, including layout, components, colors, and any visible text.';

    return this.complete(messages, system);
  }

  /**
   * Multi-turn conversation.
   * Accepts either a plain ChatMessage array or an object with a `messages`
   * key (and optional `system` key) for compatibility with callers such as
   * IntentParser and TaskPlanner.
   */
  async chat(
    messagesOrOptions:
      | ChatMessage[]
      | { messages: ChatMessage[]; system?: string },
  ): Promise<string> {
    let messages: ChatMessage[];
    let systemPrompt: string | undefined;

    if (Array.isArray(messagesOrOptions)) {
      messages = messagesOrOptions;
    } else {
      messages = messagesOrOptions.messages;
      systemPrompt = messagesOrOptions.system;
    }

    const anthropicMessages: Anthropic.MessageParam[] = messages.map((m) => ({
      role: m.role,
      content: m.content,
    }));

    return this.complete(anthropicMessages, systemPrompt, true);
  }
}
