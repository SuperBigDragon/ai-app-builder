import { exec, spawn } from 'child_process';
import { promisify } from 'util';
import * as path from 'path';
import * as fs from 'fs-extra';
import screenshot from 'screenshot-desktop';

import {
  BasePlatformAdapter,
  PlatformCapabilities,
  ShellOptions,
  ShellResult,
} from './base-adapter';

const execAsync = promisify(exec);

// ─── Linux Adapter ────────────────────────────────────────────────────────────

/**
 * Platform adapter for Linux (and macOS, as a fallback).
 *
 * All shell commands are executed through `bash -c`.
 * Directory compression uses the system `zip` utility.
 */
export class LinuxAdapter extends BasePlatformAdapter {
  get name(): string {
    return 'linux';
  }

  // ── Shell ──────────────────────────────────────────────────────────────────

  async executeShell(
    command: string,
    cwd?: string | ShellOptions,
  ): Promise<ShellResult> {
    const resolvedCwd = this.resolveCwd(cwd);

    return new Promise<ShellResult>((resolve) => {
      let stdout = '';
      let stderr = '';

      const proc = spawn('bash', ['-c', command], {
        cwd: resolvedCwd,
        shell: false,
      });

      proc.stdout.on('data', (chunk: Buffer) => {
        stdout += chunk.toString();
      });
      proc.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString();
      });

      proc.on('close', (exitCode) => {
        const code = exitCode ?? 1;
        resolve({ stdout, stderr, exitCode: code, failed: code !== 0 });
      });

      proc.on('error', (err) => {
        resolve({
          stdout,
          stderr: stderr + err.message,
          exitCode: 1,
          failed: true,
        });
      });
    });
  }

  // ── File System ────────────────────────────────────────────────────────────

  async writeFile(filePath: string, content: string): Promise<void> {
    await fs.ensureDir(path.dirname(filePath));
    await fs.writeFile(filePath, content, 'utf8');
  }

  async readFile(filePath: string): Promise<string> {
    return fs.readFile(filePath, 'utf8');
  }

  async fileExists(filePath: string): Promise<boolean> {
    return fs.pathExists(filePath);
  }

  // ── Process Management ─────────────────────────────────────────────────────

  async startProcess(execPath: string, args: string[] = []): Promise<void> {
    const child = spawn(execPath, args, {
      detached: true,
      stdio: 'ignore',
    });
    child.unref();
  }

  async killProcess(processName: string): Promise<void> {
    try {
      // pkill matches by process name substring
      await execAsync(`pkill -f "${processName}"`);
    } catch {
      // Process may not be running — treat as non-fatal
    }
  }

  // ── Screen Capture ─────────────────────────────────────────────────────────

  async captureScreen(): Promise<Buffer> {
    const result = await screenshot({ format: 'png' });
    if (typeof result === 'string') {
      const data = await fs.readFile(result);
      await fs.remove(result).catch(() => undefined);
      return data;
    }
    return result as Buffer;
  }

  // ── Compression ────────────────────────────────────────────────────────────

  async compressDir(source: string, dest: string): Promise<void> {
    // Run zip from within the source directory so paths in the archive are relative
    const result = await this.executeShell(`zip -rq "${dest}" .`, source);
    if (result.failed) {
      throw new Error(
        `compressDir failed (exit ${result.exitCode}): ${result.stderr}`,
      );
    }
  }

  // ── Capabilities ───────────────────────────────────────────────────────────

  platformCapabilities(): PlatformCapabilities {
    return {
      supportedFrameworks: [
        'electron',
        'gtk',
        'qt',
        'react',
        'vue',
        'angular',
        'django',
        'flask',
        'express',
      ],
      packageFormats: ['deb', 'rpm', 'appimage', 'snap', 'flatpak', 'tar.gz', 'zip'],
      shellTypes: ['bash', 'sh', 'zsh', 'fish'],
    };
  }
}
