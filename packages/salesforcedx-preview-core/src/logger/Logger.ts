// Type definition for VS Code OutputChannel to avoid direct vscode dependency
interface OutputChannel {
  appendLine(value: string): void;
  show(preserveFocus?: boolean): void;
  dispose(): void;
}

export enum LogLevel {
  DEBUG = 0,
  INFO = 1,
  WARN = 2,
  ERROR = 3
}

export class Logger {
  private static sharedOutputChannel?: OutputChannel;
  private static logLevel: LogLevel = LogLevel.INFO;
  private className: string;

  constructor(className: string) {
    this.className = className;
  }

  public static initializeOutputChannel(outputChannel: OutputChannel): void {
    Logger.sharedOutputChannel = outputChannel;
  }

  public static getOutputChannel(): OutputChannel | undefined {
    return Logger.sharedOutputChannel;
  }

  public static setLogLevel(level: LogLevel): void {
    Logger.logLevel = level;
  }

  public static disposeOutputChannel(): void {
    if (Logger.sharedOutputChannel) {
      Logger.sharedOutputChannel.dispose();
      Logger.sharedOutputChannel = undefined;
    }
  }

  public debug(message: string, ...args: any[]): void {
    if (Logger.logLevel <= LogLevel.DEBUG) {
      this.log('DEBUG', message, ...args);
    }
  }

  public info(message: string, ...args: any[]): void {
    if (Logger.logLevel <= LogLevel.INFO) {
      this.log('INFO', message, ...args);
    }
  }

  public warn(message: string, ...args: any[]): void {
    if (Logger.logLevel <= LogLevel.WARN) {
      this.log('WARN', message, ...args);
    }
  }

  public error(message: string, error?: Error | any, ...args: any[]): void {
    if (Logger.logLevel <= LogLevel.ERROR) {
      const errorMessage = error instanceof Error ? error.message : error;
      const errorStack = error instanceof Error ? error.stack : undefined;

      this.log('ERROR', message, ...args);

      if (errorMessage) {
        this.logToOutput(`  Error: ${errorMessage}`);
      }
      if (errorStack) {
        this.logToOutput(`  Stack: ${errorStack}`);
      }
    }
  }

  private log(level: string, message: string, ...args: any[]): void {
    const timestamp = new Date().toISOString();
    const formattedMessage = this.formatMessage(message, ...args);
    const logLine = `[${timestamp}] [${level}] [${this.className}] ${formattedMessage}`;
    this.logToOutput(logLine);
  }

  private logToOutput(message: string): void {
    if (Logger.sharedOutputChannel) {
      Logger.sharedOutputChannel.appendLine(message);
    } else {
      // Fallback to console when output channel is not initialized
      console.log(message);
    }
  }

  private formatMessage(message: string, ...args: any[]): string {
    if (args.length === 0) {
      return message;
    }

    const formattedArgs = args
      .map(arg => {
        if (typeof arg === 'object') {
          try {
            return JSON.stringify(arg, null, 2);
          } catch {
            return String(arg);
          }
        }
        return String(arg);
      })
      .join(' ');

    return `${message} ${formattedArgs}`;
  }

  public show(): void {
    if (Logger.sharedOutputChannel) {
      Logger.sharedOutputChannel.show(true);
    }
  }
}
