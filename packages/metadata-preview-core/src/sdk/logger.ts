export enum LogLevel {
  DEBUG = 0,
  INFO = 1,
  WARN = 2,
  ERROR = 3
}

/**
 * Host-implemented structured logger. The engine and all bundled plugins log
 * through this contract; hosts decide whether to route to a VS Code
 * OutputChannel, a Pino child logger, or stdout.
 */
export interface ILogger {
  debug(message: string, ...args: unknown[]): void;
  info(message: string, ...args: unknown[]): void;
  warn(message: string, ...args: unknown[]): void;
  error(message: string, error?: unknown, ...args: unknown[]): void;
  child(name: string): ILogger;
}
