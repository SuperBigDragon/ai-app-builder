import { exec, spawn } from 'child_process';
import { promisify } from 'util';
import * as path from 'path';
import * as fs from 'fs-extra';

import {
  BasePlatformAdapter,
  PlatformCapabilities,
  ShellOptions,
  ShellResult,
} from './base-adapter';

const execAsync = promisify(exec);

// ─── Android Adapter ──────────────────────────────────────────────────────────

/**
 * Platform adapter for Android devices/emulators accessed via ADB.
 *
 * All shell commands are tunnelled through `adb shell`.
 * Screen capture uses `adb exec-out screencap -p` which streams raw PNG bytes.
 *
 * Prerequisites:
 *  - `adb` must be on PATH.
 *  - Exactly one device/emulator connected (or ANDROID_SERIAL env var set).
 */
export class AndroidAdapter extends BasePlatformAdapter {
  /** Optional ADB serial to target a specific device. */
  private serial: string | undefined;

  constructor(serial?: string) {
    super();
    this.serial = serial ?? process.env.ANDROID_SERIAL;
  }

  get name(): string {
    return 'android';
  }

  // ── ADB Helper ─────────────────────────────────────────────────────────────

  /** Build the common `adb [-s <serial>]` prefix. */
  private adbPrefix(): string {
    return this.serial ? `adb -s ${this.serial}` : 'adb';
  }

  /**
   * Run an arbitrary adb command on the HOST and capture its output.
   */
  private async runAdb(args: string): Promise<ShellResult> {
    try {
      const { stdout, stderr } = await execAsync(`${this.adbPrefix()} ${args}`);
      return { stdout, stderr, exitCode: 0, failed: false };
    } catch (err: unknown) {
      const e = err as { stdout?: string; stderr?: string; code?: number };
      return {
        stdout: e.stdout ?? '',
        stderr: e.stderr ?? String(err),
        exitCode: e.code ?? 1,
        failed: true,
      };
    }
  }

  // ── Shell ──────────────────────────────────────────────────────────────────

  /**
   * Execute a command on the Android device via `adb shell`.
   * When `cwd` is provided the command is prefixed with `cd <cwd> &&`.
   */
  async executeShell(
    command: string,
    cwd?: string | ShellOptions,
  ): Promise<ShellResult> {
    const resolvedCwd = this.resolveCwd(cwd);
    const deviceCmd = resolvedCwd
      ? `cd "${resolvedCwd}" && ${command}`
      : command;

    return this.runAdb(`shell ${deviceCmd}`);
  }

  // ── File System ────────────────────────────────────────────────────────────

  /**
   * Push a file to the device using `adb push`.
   * Content is written to a local temp file first, then pushed.
   */
  async writeFile(filePath: string, content: string): Promise<void> {
    const tmpDir = process.env.TMPDIR ?? '/tmp';
    const tmpFile = path.join(tmpDir, `adb_write_${Date.now()}.tmp`);
    try {
      await fs.writeFile(tmpFile, content, 'utf8');
      const result = await this.runAdb(`push "${tmpFile}" "${filePath}"`);
      if (result.failed) {
        throw new Error(
          `adb push failed (exit ${result.exitCode}): ${result.stderr}`,
        );
      }
    } finally {
      await fs.remove(tmpFile).catch(() => undefined);
    }
  }

  /**
   * Pull a file from the device using `adb pull` and return its content.
   */
  async readFile(filePath: string): Promise<string> {
    const tmpDir = process.env.TMPDIR ?? '/tmp';
    const tmpFile = path.join(tmpDir, `adb_read_${Date.now()}.tmp`);
    try {
      const result = await this.runAdb(`pull "${filePath}" "${tmpFile}"`);
      if (result.failed) {
        throw new Error(
          `adb pull failed (exit ${result.exitCode}): ${result.stderr}`,
        );
      }
      return fs.readFile(tmpFile, 'utf8');
    } finally {
      await fs.remove(tmpFile).catch(() => undefined);
    }
  }

  /**
   * Check whether a file exists on the device by trying to `ls` it.
   */
  async fileExists(filePath: string): Promise<boolean> {
    const result = await this.executeShell(`ls "${filePath}" 2>/dev/null`);
    return !result.failed && result.stdout.trim().length > 0;
  }

  // ── Process Management ─────────────────────────────────────────────────────

  /**
   * Start an Android activity via `adb shell am start`.
   *
   * `path` is interpreted as an Android component name in one of these forms:
   *  - `com.example.app/.MainActivity`          (component)
   *  - `com.example.app`                        (package, starts default activity)
   *
   * Additional args can contain raw `am start` options.
   */
  async startProcess(activityPath: string, args: string[] = []): Promise<void> {
    const isComponent = activityPath.includes('/');
    const amArgs = isComponent
      ? `-n "${activityPath}"`
      : `-a android.intent.action.MAIN -c android.intent.category.LAUNCHER -p "${activityPath}"`;

    const extraArgs = args.length > 0 ? ` ${args.join(' ')}` : '';
    const result = await this.executeShell(`am start ${amArgs}${extraArgs}`);
    if (result.failed) {
      throw new Error(
        `am start failed (exit ${result.exitCode}): ${result.stderr}`,
      );
    }
  }

  /**
   * Force-stop an application package on the device.
   * `name` is treated as the package name (e.g. `com.example.app`).
   */
  async killProcess(name: string): Promise<void> {
    await this.executeShell(`am force-stop "${name}"`);
  }

  // ── Screen Capture ─────────────────────────────────────────────────────────

  /**
   * Capture the device screen as a PNG buffer using:
   *   `adb exec-out screencap -p`
   *
   * This streams raw PNG bytes directly from the device without creating a
   * temporary file on the device filesystem.
   */
  async captureScreen(): Promise<Buffer> {
    return new Promise<Buffer>((resolve, reject) => {
      const adb = this.adbPrefix();
      const fullCmd = `${adb} exec-out screencap -p`;
      const parts = fullCmd.split(' ');
      const cmd = parts[0];
      const cmdArgs = parts.slice(1);

      const proc = spawn(cmd, cmdArgs, { shell: false });

      const chunks: Buffer[] = [];
      proc.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));

      let stderr = '';
      proc.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString();
      });

      proc.on('close', (code) => {
        if (code !== 0) {
          reject(
            new Error(`screencap failed (exit ${code ?? 'null'}): ${stderr}`),
          );
        } else {
          resolve(Buffer.concat(chunks));
        }
      });

      proc.on('error', reject);
    });
  }

  // ── Compression ────────────────────────────────────────────────────────────

  /**
   * Compress a directory on the device using the device-side `zip` utility,
   * then pull the resulting archive to the host at `dest`.
   */
  async compressDir(source: string, dest: string): Promise<void> {
    const deviceArchive = `${source}.zip`;

    // Compress on device
    const zipResult = await this.executeShell(`zip -rq "${deviceArchive}" .`, source);
    if (zipResult.failed) {
      throw new Error(
        `Device zip failed (exit ${zipResult.exitCode}): ${zipResult.stderr}`,
      );
    }

    // Pull to host
    const pullResult = await this.runAdb(`pull "${deviceArchive}" "${dest}"`);
    if (pullResult.failed) {
      throw new Error(
        `adb pull archive failed (exit ${pullResult.exitCode}): ${pullResult.stderr}`,
      );
    }

    // Clean up archive on device
    await this.executeShell(`rm -f "${deviceArchive}"`).catch(() => undefined);
  }

  // ── Capabilities ───────────────────────────────────────────────────────────

  platformCapabilities(): PlatformCapabilities {
    return {
      supportedFrameworks: [
        'android-native',
        'react-native',
        'flutter',
        'ionic',
        'capacitor',
        'xamarin',
      ],
      packageFormats: ['apk', 'aab'],
      shellTypes: ['sh', 'adb-shell'],
    };
  }
}
