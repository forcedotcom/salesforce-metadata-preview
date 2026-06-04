import * as vscode from 'vscode';
import { ILogger } from '@salesforce/metadata-preview-core';

const safeStringify = (v: unknown): string => {
  if (typeof v === 'string') return v;
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
};

/**
 * VS Code {@link ILogger} that writes structured lines to a
 * `vscode.OutputChannel`. Each line is prefixed with `[ISO timestamp] [LEVEL]`
 * and any component tags accumulated via {@link VSCodeLogger.child} (e.g.
 * `[OrgManager]`, `[salesforce.flow]`) to keep the Output panel attributable.
 *
 * The channel is owned by `extension.ts`; this logger only writes to it (and
 * `child()` shares the same channel), so there is intentionally no `dispose()`.
 */
export class VSCodeLogger implements ILogger {
  /** Accumulated component tags (outermost first), rendered as `[a] [b]`. */
  private readonly tags: readonly string[];

  constructor(
    private readonly channel: vscode.OutputChannel,
    tags: readonly string[] = []
  ) {
    this.tags = tags;
  }

  debug = (msg: string, ...args: unknown[]): void => this.write('DEBUG', msg, args);
  info = (msg: string, ...args: unknown[]): void => this.write('INFO', msg, args);
  warn = (msg: string, ...args: unknown[]): void => this.write('WARN', msg, args);
  error = (msg: string, err?: unknown, ...args: unknown[]): void => {
    const all = err !== undefined ? [err, ...args] : args;
    this.write('ERROR', msg, all);
  };

  child = (name: string): ILogger => new VSCodeLogger(this.channel, [...this.tags, name]);

  private write(level: string, msg: string, args: unknown[]): void {
    const ts = new Date().toISOString();
    const tagStr = this.tags.length ? ' ' + this.tags.map(t => `[${t}]`).join(' ') : '';
    const argStr = args.length ? ' ' + args.map(a => safeStringify(a)).join(' ') : '';
    this.channel.appendLine(`[${ts}] [${level}]${tagStr} ${msg}${argStr}`);
  }
}
