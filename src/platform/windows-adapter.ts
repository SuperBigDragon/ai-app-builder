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

// ─── Windows Adapter ─────────────────────────────────────────────────────────

/**
 * Platform adapter for Microsoft Windows.
 *
 * Shell execution automatically chooses between PowerShell and cmd.exe:
 *  - Commands that start with recognised PowerShell verbs/cmdlets, or that
 *    explicitly use `powershell`/`pwsh`, are forwarded to PowerShell.
 *  - Everything else goes to cmd.exe.
 */
export class WindowsAdapter extends BasePlatformAdapter {
  get name(): string {
    return 'windows';
  }

  // ── Shell ──────────────────────────────────────────────────────────────────

  async executeShell(
    command: string,
    cwd?: string | ShellOptions,
  ): Promise<ShellResult> {
    const resolvedCwd = this.resolveCwd(cwd);
    const usePowerShell = this.requiresPowerShell(command);

    const shell = usePowerShell ? 'powershell.exe' : 'cmd.exe';
    const args = usePowerShell
      ? ['-NoProfile', '-NonInteractive', '-Command', command]
      : ['/c', command];

    return new Promise<ShellResult>((resolve) => {
      let stdout = '';
      let stderr = '';

      const proc = spawn(shell, args, {
        cwd: resolvedCwd,
        shell: false,
        windowsHide: true,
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

  /**
   * Heuristic: use PowerShell for commands that reference PS-specific
   * verbs/cmdlets or that explicitly invoke powershell/pwsh.
   */
  private requiresPowerShell(command: string): boolean {
    const lower = command.toLowerCase().trim();
    if (lower.startsWith('powershell') || lower.startsWith('pwsh')) return true;

    const psCmdlets = [
      'get-',
      'set-',
      'new-',
      'remove-',
      'invoke-',
      'start-',
      'stop-',
      'compress-archive',
      'expand-archive',
      'select-object',
      'where-object',
      'format-',
      'write-output',
      'write-host',
      '$',
    ];
    return psCmdlets.some((v) => lower.includes(v));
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
      windowsHide: false,
    });
    child.unref();
  }

  async killProcess(processName: string): Promise<void> {
    // taskkill accepts a process name (with or without .exe)
    const name = processName.endsWith('.exe')
      ? processName
      : `${processName}.exe`;
    try {
      await execAsync(`taskkill /IM "${name}" /F`);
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
    const command = `Compress-Archive -Path "${source}\\*" -DestinationPath "${dest}" -Force`;
    const result = await this.executeShell(command);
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
        'nw.js',
        '.net',
        'wpf',
        'winforms',
        'react',
        'vue',
        'angular',
      ],
      packageFormats: ['exe', 'msi', 'zip', 'nupkg', 'appx'],
      shellTypes: ['powershell', 'cmd', 'wsl'],
    };
  }
}
