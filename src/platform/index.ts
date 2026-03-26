import { BasePlatformAdapter } from './base-adapter';
import { WindowsAdapter } from './windows-adapter';
import { LinuxAdapter } from './linux-adapter';
import { AndroidAdapter } from './android-adapter';

// Re-export everything consumers may need
export { BasePlatformAdapter } from './base-adapter';
export type { ShellResult, PlatformCapabilities } from './base-adapter';
export { WindowsAdapter } from './windows-adapter';
export { LinuxAdapter } from './linux-adapter';
export { AndroidAdapter } from './android-adapter';

// ─── Platform Detection ───────────────────────────────────────────────────────

/**
 * Detect the current platform from the Node.js runtime environment.
 *
 * Detection order:
 *  1. `ANDROID_ROOT` env var set  → android
 *  2. `process.platform === 'win32'`  → windows
 *  3. Everything else              → linux
 */
function detectPlatform(): string {
  if (process.env.ANDROID_ROOT) return 'android';
  if (process.platform === 'win32') return 'windows';
  return 'linux';
}

// ─── Factory ──────────────────────────────────────────────────────────────────

/**
 * Create and return the appropriate platform adapter.
 *
 * @param platform  Optional explicit platform name: `"windows"`, `"linux"`,
 *                  or `"android"`.  When omitted, the platform is detected
 *                  automatically from the runtime environment.
 * @returns         A concrete {@link BasePlatformAdapter} for the target platform.
 */
export function createAdapter(platform?: string): BasePlatformAdapter {
  const detected = platform ?? detectPlatform();

  switch (detected) {
    case 'windows':
      return new WindowsAdapter();

    case 'linux':
      return new LinuxAdapter();

    case 'android':
      return new AndroidAdapter();

    default:
      // Unknown/unsupported platform string — fall back to OS detection
      return process.platform === 'win32'
        ? new WindowsAdapter()
        : new LinuxAdapter();
  }
}
