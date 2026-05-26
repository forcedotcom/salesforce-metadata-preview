import { ILogger } from '@salesforce/metadata-preview-core';
import * as vscode from 'vscode';

/**
 * VS Code implementation of ILogger using Output Channel.
 */
export class VSCodeLogger implements ILogger {
  private outputChannel: vscode.OutputChannel;

  constructor(channelName: string = 'Salesforce Metadata Preview') {
    this.outputChannel = vscode.window.createOutputChannel(channelName);
  }

  debug(message: string, context?: Record<string, unknown>): void {
    this.log('DEBUG', message, context);
  }

  info(message: string, context?: Record<string, unknown>): void {
    this.log('INFO', message, context);
  }

  warn(message: string, context?: Record<string, unknown>): void {
    this.log('WARN', message, context);
  }

  error(message: string, error?: Error, context?: Record<string, unknown>): void {
    const errorContext = error
      ? {
          ...context,
          error: error.message,
          stack: error.stack
        }
      : context;
    this.log('ERROR', message, errorContext);
  }

  private log(level: string, message: string, context?: Record<string, unknown>): void {
    const timestamp = new Date().toISOString();
    const contextStr = context ? ` ${JSON.stringify(context)}` : '';
    this.outputChannel.appendLine(`[${timestamp}] [${level}] ${message}${contextStr}`);
  }

  /**
   * Show the output channel in the UI.
   */
  show(): void {
    this.outputChannel.show();
  }

  /**
   * Dispose of the output channel.
   */
  dispose(): void {
    this.outputChannel.dispose();
  }
}
