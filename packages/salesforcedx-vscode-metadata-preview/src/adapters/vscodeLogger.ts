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
 * VS Code host implementation of {@link ILogger}. Wraps a
 * `vscode.OutputChannel` so the engine-scoped logger threaded into
 * `PreviewEngine` routes structured log lines into the IDE's Output panel.
 *
 * Each level prepends `[ISO timestamp] [LEVEL]`, plus any component tag(s)
 * accumulated via {@link VSCodeLogger.child} (e.g. `[OrgManager]`,
 * `[salesforce.flow]`), so log lines stay attributable and greppable across
 * the channel's history — the engine calls `child(name)` for every component
 * and per-plugin, so honoring the tag here preserves that attribution.
 *
 * Ownership note: this logger is a *borrower* of the channel — it only writes,
 * never disposes. The channel's lifecycle is owned by `extension.ts`
 * (`createOutputChannel` at activation, `dispose()` in `deactivate`).
 * Deliberately no `dispose()` here: `child()` returns a sibling sharing the
 * same channel, so a logger-level dispose would tear the channel out from
 * under the extension and every sibling/parent logger. Channel lifecycle
 * stays with its owner.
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
