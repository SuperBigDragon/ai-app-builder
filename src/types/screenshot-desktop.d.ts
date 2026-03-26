// Ambient module declaration for screenshot-desktop.
// The package has no bundled @types; this shim satisfies TypeScript's strict
// module-resolution without disabling noImplicitAny globally.

declare module 'screenshot-desktop' {
  interface ScreenshotOptions {
    /** Output format: 'png' (default) or 'jpg' */
    format?: 'png' | 'jpg';
    /** Display index (multi-monitor support) */
    screen?: number;
    /** Write directly to this file path and return the path */
    filename?: string;
  }

  /**
   * Capture the screen.
   * Returns a file path string when `filename` is provided, otherwise returns
   * a raw image Buffer.
   */
  function screenshot(options?: ScreenshotOptions): Promise<Buffer | string>;

  namespace screenshot {
    /** List available displays */
    function listDisplays(): Promise<Array<{ id: number; name: string }>>;
  }

  export = screenshot;
}
