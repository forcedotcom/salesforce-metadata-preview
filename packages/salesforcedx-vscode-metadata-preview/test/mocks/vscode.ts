type Handler<T> = (arg: T) => void | Promise<void>;

export const ProgressLocation = {
  Notification: 15
};

export const ViewColumn = {
  One: 1
};

export class ThemeIcon {
  constructor(public readonly id: string) {}
}

export class RelativePattern {
  constructor(
    public readonly base: unknown,
    public readonly pattern: string
  ) {}
}

export const window = {
  activeTextEditor: undefined as unknown,
  showErrorMessage: jest.fn(),
  showWarningMessage: jest.fn(),
  showInformationMessage: jest.fn(),
  withProgress: jest.fn(async (_options, task: () => Promise<unknown>) => task()),
  createOutputChannel: jest.fn(() => ({
    appendLine: jest.fn(),
    show: jest.fn(),
    dispose: jest.fn()
  })),
  onDidChangeActiveTextEditor: jest.fn((_handler: Handler<unknown>) => ({
    dispose: jest.fn()
  })),
  onDidChangeActiveColorTheme: jest.fn((_handler: Handler<unknown>) => ({
    dispose: jest.fn()
  })),
  createWebviewPanel: jest.fn(() => ({
    webview: {
      html: '',
      postMessage: jest.fn(async () => true),
      onDidReceiveMessage: jest.fn((_handler: Handler<unknown>) => ({ dispose: jest.fn() }))
    },
    onDidDispose: jest.fn((_handler: Handler<void>) => ({ dispose: jest.fn() })),
    dispose: jest.fn()
  }))
};

export const workspace = {
  workspaceFolders: undefined as unknown,
  createFileSystemWatcher: jest.fn(() => ({
    onDidChange: jest.fn(),
    onDidCreate: jest.fn(),
    onDidDelete: jest.fn(),
    dispose: jest.fn()
  })),
  // Default: return the caller-supplied default (so unset settings resolve to
  // their `false` default). A test overrides this to force a setting on.
  getConfiguration: jest.fn(() => ({
    get: jest.fn((_key: string, defaultValue?: unknown) => defaultValue)
  })),
  onDidChangeConfiguration: jest.fn((_handler: Handler<unknown>) => ({
    dispose: jest.fn()
  })),
  // Default: echo the path back (as VS Code does for a file outside any workspace).
  asRelativePath: jest.fn((pathOrUri: string) => pathOrUri)
};

export const commands = {
  registerCommand: jest.fn(() => ({ dispose: jest.fn() })),
  executeCommand: jest.fn(),
  getCommands: jest.fn(async (_filterInternal?: boolean) => [] as string[])
};

// The Salesforce Core extension is brokered at runtime via `extensions
// .getExtension`. Default: not found (so the telemetry broker throws a clean
// "not found" that the never-throw provider swallows). Broker tests override
// the return value per-case.
export const extensions = {
  getExtension: jest.fn(() => undefined as unknown)
};
