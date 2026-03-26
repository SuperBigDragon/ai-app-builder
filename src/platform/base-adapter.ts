// ─── Result & Capability Types ───────────────────────────────────────────────

export interface ShellResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  failed: boolean;
}

export interface PlatformCapabilities {
  supportedFrameworks: string[];
  packageFormats: string[];
  shellTypes: string[];
}

/**
 * Shell execution options object form.
 * Allows callers to pass `{ cwd: '/some/path' }` instead of a raw string.
 */
export interface ShellOptions {
  cwd?: string;
}

// ─── Abstract Base Adapter ───────────────────────────────────────────────────

/**
 * BasePlatformAdapter defines the contract that every platform-specific
 * adapter must fulfil.  Concrete subclasses implement the primitives
 * required by the agent to build and run applications on their target
 * platform.
 */
export abstract class BasePlatformAdapter {
  /**
   * Execute a shell command and return its output.
   *
   * @param command  The command string to run.
   * @param cwd      Optional working directory — either a plain path string
   *                 or a `{ cwd: string }` options object (both forms are
   *                 accepted for backwards compatibility).
   */
  abstract executeShell(
    command: string,
    cwd?: string | ShellOptions,
  ): Promise<ShellResult>;

  /**
   * Write text content to a file, creating intermediate directories as needed.
   */
  abstract writeFile(path: string, content: string): Promise<void>;

  /**
   * Read the entire content of a text file.
   */
  abstract readFile(path: string): Promise<string>;

  /**
   * Return `true` if the file (or directory) at `path` exists.
   */
  abstract fileExists(path: string): Promise<boolean>;

  /**
   * Launch an executable, optionally passing command-line arguments.
   * The process runs detached; the method resolves once the spawn succeeds.
   */
  abstract startProcess(path: string, args?: string[]): Promise<void>;

  /**
   * Attempt to kill every running process whose name matches `name`.
   */
  abstract killProcess(name: string): Promise<void>;

  /**
   * Capture the primary display and return the screenshot as a PNG Buffer.
   */
  abstract captureScreen(): Promise<Buffer>;

  /**
   * Alias for {@link captureScreen} — used by VisionVerifier.
   * The default implementation delegates to captureScreen().
   */
  takeScreenshot(): Promise<Buffer> {
    return this.captureScreen();
  }

  /**
   * Compress the directory at `source` into an archive at `dest`.
   */
  abstract compressDir(source: string, dest: string): Promise<void>;

  /**
   * Describe the capabilities of this platform.
   */
  abstract platformCapabilities(): PlatformCapabilities;

  /**
   * Human-readable platform name (e.g. "windows", "linux", "android").
   */
  abstract get name(): string;

  // ── Utility ──────────────────────────────────────────────────────────────

  /**
   * Normalise the second argument of executeShell to a plain string or
   * undefined.  Concrete adapters can call this helper in their
   * implementation to avoid duplicating the logic.
   */
  protected resolveCwd(cwd?: string | ShellOptions): string | undefined {
    if (!cwd) return undefined;
    if (typeof cwd === 'string') return cwd;
    return cwd.cwd;
  }
}
