export interface LaunchArgs {
  preferredPort: number;
  noOpen: boolean;
  unknown: string[];
  portInvalid: boolean;
}

export interface StartServerOptions {
  distDir: string;
  preferredPort?: number;
  host?: string;
  open?: boolean;
  opener?: (url: string) => unknown;
  log?: (line: string) => void;
  portSpan?: number;
}

export interface ServerHandle {
  port: number;
  url: string;
  shifted: boolean;
  server: unknown;
  close: () => Promise<void>;
}

export function parseLaunchArgs(argv: string[], env?: Record<string, string | undefined>): LaunchArgs;
export function defaultOpener(url: string, platform?: string): Promise<boolean>;
export function startServer(options: StartServerOptions): Promise<ServerHandle>;
