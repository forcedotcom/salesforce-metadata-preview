import * as vscode from 'vscode';
import {
  AFV_EXTENSION_ID,
  AFV_SIDEBAR_COMMANDS,
  SUBMIT_PROMPT_COMMAND,
  type SubmitPromptResult
} from '../../src/agentforceVibes/agentforceVibesApi';
import {
  CALLER_ID,
  TOO_OLD_MESSAGE,
  VibesFixClient,
  getAfvAvailability,
  getAfvVersion,
  isOlderThan
} from '../../src/agentforceVibes/vibesFixClient';

type SubmitRequest = {
  prompt: string;
  requestId: string;
  callerId?: string;
  context?: string;
  conversationId?: string;
};

const PAYLOAD = { prompt: 'fix it', context: 'the errors' };
const accepted = (conversationId = 'conv-1'): SubmitPromptResult => ({
  version: 1,
  status: 'accepted',
  conversationId
});

describe('VibesFixClient', () => {
  let activate: jest.Mock;
  let extension: { isActive: boolean; activate: jest.Mock; packageJSON: { version: unknown } };
  let registered: string[];
  /** Results handed back by the submit command, in order; the last one repeats. */
  let submitResults: Array<() => unknown>;
  let sidebarImpl: () => Promise<unknown>;

  const submits = (): SubmitRequest[] =>
    (vscode.commands.executeCommand as jest.Mock).mock.calls
      .filter(call => call[0] === SUBMIT_PROMPT_COMMAND)
      .map(call => call[1] as SubmitRequest);

  const otherCommands = (): string[] =>
    (vscode.commands.executeCommand as jest.Mock).mock.calls
      .map(call => call[0] as string)
      .filter(command => command !== SUBMIT_PROMPT_COMMAND);

  const respondWith = (...results: unknown[]): void => {
    submitResults = results.map(result => () => result);
  };

  const make = (options: ConstructorParameters<typeof VibesFixClient>[0] = {}): VibesFixClient =>
    new VibesFixClient({ retryBackoffMs: [0, 0], ...options });

  beforeEach(() => {
    jest.clearAllMocks();
    activate = jest.fn(async () => undefined);
    extension = { isActive: true, activate, packageJSON: { version: '4.40.0' } };
    registered = [SUBMIT_PROMPT_COMMAND, AFV_SIDEBAR_COMMANDS[0]];
    submitResults = [() => accepted()];
    sidebarImpl = async () => undefined;
    (vscode.extensions.getExtension as jest.Mock).mockImplementation((id: string) =>
      id === AFV_EXTENSION_ID ? extension : undefined
    );
    (vscode.commands.getCommands as jest.Mock).mockImplementation(async () => registered);
    (vscode.commands.executeCommand as jest.Mock).mockImplementation(async (command: string) => {
      if (command === SUBMIT_PROMPT_COMMAND) {
        const next = submitResults.length > 1 ? submitResults.shift()! : submitResults[0];
        return next();
      }
      return sidebarImpl();
    });
  });

  describe('probing Agentforce Vibes', () => {
    it('fails at once when Agentforce Vibes is not installed', async () => {
      (vscode.extensions.getExtension as jest.Mock).mockReturnValue(undefined);
      const outcome = await make().handOff(PAYLOAD);

      expect(outcome).toMatchObject({ delivered: false, reason: 'not-installed', attempts: 1 });
      // VS Code hides a disabled extension from getExtension, so the message covers both.
      expect((outcome as { userMessage: string }).userMessage).toContain('not installed or is disabled');
      expect(submits()).toHaveLength(0);
    });

    it('activates Agentforce Vibes first when it is installed but not active', async () => {
      extension.isActive = false;
      const outcome = await make().handOff(PAYLOAD);

      expect(activate).toHaveBeenCalledTimes(1);
      expect(outcome.delivered).toBe(true);
    });

    it('does not activate an already active extension', async () => {
      await make().handOff(PAYLOAD);
      expect(activate).not.toHaveBeenCalled();
    });

    it('says the extension is too old when the command is missing from a pre-4.39.1 build', async () => {
      registered = [];
      extension.packageJSON.version = '4.38.2';
      const outcome = await make().handOff(PAYLOAD);

      expect(outcome).toMatchObject({ delivered: false, reason: 'too-old', attempts: 1 });
      expect((outcome as { userMessage: string }).userMessage).toContain('4.39.1');
      expect(submits()).toHaveLength(0);
    });

    it('retries, then reports unavailable, when a current build never registers the command', async () => {
      registered = [];
      const outcome = await make().handOff(PAYLOAD);

      expect(outcome).toMatchObject({ delivered: false, reason: 'unavailable', attempts: 3 });
      expect((outcome as { userMessage: string }).userMessage).toContain('has not finished starting');
      expect(submits()).toHaveLength(0);
    });

    it('does not call a build "too old" when its version cannot be read', async () => {
      registered = [];
      extension.packageJSON.version = undefined;
      const outcome = await make().handOff(PAYLOAD);
      expect(outcome).toMatchObject({ delivered: false, reason: 'unavailable' });
    });

    it('picks up a command that registers between attempts', async () => {
      registered = [];
      let calls = 0;
      (vscode.commands.getCommands as jest.Mock).mockImplementation(async () => {
        calls++;
        return calls >= 2 ? [SUBMIT_PROMPT_COMMAND] : [];
      });
      const outcome = await make().handOff(PAYLOAD);
      expect(outcome).toMatchObject({ delivered: true, attempts: 2 });
    });
  });

  describe('a delivered hand-off', () => {
    it('sends the prompt, context and caller id under a fresh request id, with no conversation yet', async () => {
      const outcome = await make().handOff(PAYLOAD);

      expect(outcome).toEqual({
        delivered: true,
        conversationId: 'conv-1',
        isContinuation: false,
        freshRetry: false,
        attempts: 1
      });
      expect(submits()).toHaveLength(1);
      expect(submits()[0]).toEqual({
        prompt: 'fix it',
        context: 'the errors',
        callerId: CALLER_ID,
        requestId: expect.stringMatching(/^[0-9a-f-]{36}$/)
      });
      expect(submits()[0]).not.toHaveProperty('conversationId');
    });

    it('omits the context key when there is no context', async () => {
      await make().handOff({ prompt: 'fix it' });
      expect(submits()[0]).not.toHaveProperty('context');
    });

    it('uses a new request id for each hand-off', async () => {
      const client = make();
      await client.handOff(PAYLOAD);
      await client.handOff(PAYLOAD);
      expect(submits()[0].requestId).not.toBe(submits()[1].requestId);
    });

    it('treats an accepted turn without a conversation id as delivered and starts fresh next time', async () => {
      respondWith({ version: 1, status: 'accepted' });
      const client = make();
      const outcome = await client.handOff(PAYLOAD);

      expect(outcome).toMatchObject({ delivered: true, conversationId: undefined });
      expect(client.hasConversation).toBe(false);
    });
  });

  describe('revealing the Agentforce Vibes sidebar', () => {
    it('focuses the sidebar before submitting', async () => {
      await make().handOff(PAYLOAD);

      const calls = (vscode.commands.executeCommand as jest.Mock).mock.calls.map(call => call[0]);
      expect(calls).toEqual([AFV_SIDEBAR_COMMANDS[0], SUBMIT_PROMPT_COMMAND]);
    });

    it('falls back to the second command when the first is not registered', async () => {
      registered = [SUBMIT_PROMPT_COMMAND, AFV_SIDEBAR_COMMANDS[1]];
      await make().handOff(PAYLOAD);
      expect(otherCommands()).toEqual([AFV_SIDEBAR_COMMANDS[1]]);
    });

    it('still submits when no sidebar command exists', async () => {
      registered = [SUBMIT_PROMPT_COMMAND];
      const outcome = await make().handOff(PAYLOAD);

      expect(otherCommands()).toEqual([]);
      expect(outcome.delivered).toBe(true);
    });

    it('still submits when focusing the sidebar fails', async () => {
      sidebarImpl = async () => {
        throw new Error('no view');
      };
      const logger = { debug: jest.fn(), warn: jest.fn() };
      const outcome = await make({ logger }).handOff(PAYLOAD);

      expect(outcome.delivered).toBe(true);
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('could not focus the AFV sidebar'));
    });
  });

  describe('one conversation per fix loop', () => {
    it('sends the remembered conversation id on the next hand-off', async () => {
      const client = make();
      await client.handOff(PAYLOAD);
      expect(client.hasConversation).toBe(true);

      const second = await client.handOff(PAYLOAD);
      expect(submits()[1].conversationId).toBe('conv-1');
      expect(second).toMatchObject({ delivered: true, isContinuation: true });
    });

    it('starts a new conversation after resetConversation', async () => {
      const client = make();
      await client.handOff(PAYLOAD);
      client.resetConversation();
      expect(client.hasConversation).toBe(false);

      await client.handOff(PAYLOAD);
      expect(submits()[1]).not.toHaveProperty('conversationId');
    });

    it('drops the conversation when the source org changes, since conversations are org bound', async () => {
      const client = make();
      await client.handOff(PAYLOAD, '00DA');
      await client.handOff(PAYLOAD, '00DB');
      expect(submits()[1]).not.toHaveProperty('conversationId');
    });

    it('keeps the conversation while the org stays the same', async () => {
      const client = make();
      await client.handOff(PAYLOAD, '00DA');
      await client.handOff(PAYLOAD, '00DA');
      await client.handOff(PAYLOAD, '00DA');
      expect(submits()[1].conversationId).toBe('conv-1');
      expect(submits()[2].conversationId).toBe('conv-1');
    });

    it('keeps the conversation while the org stays unknown', async () => {
      const client = make();
      await client.handOff(PAYLOAD);
      await client.handOff(PAYLOAD);
      expect(submits()[1].conversationId).toBe('conv-1');
    });

    it.each([
      ['becomes unknown', '00DA', undefined],
      ['becomes known', undefined, '00DA']
    ])(
      'drops the conversation when the org %s, since it can no longer be tied to the same org',
      async (_name, first, next) => {
        const client = make();
        await client.handOff(PAYLOAD, first);
        const second = await client.handOff(PAYLOAD, next);

        expect(submits()[1]).not.toHaveProperty('conversationId');
        expect(second).toMatchObject({ delivered: true, isContinuation: false });
      }
    );

    it('remembers the new org after it changes, so the next hand-off continues the new conversation', async () => {
      const client = make();
      await client.handOff(PAYLOAD, '00DA');
      await client.handOff(PAYLOAD, '00DB');
      await client.handOff(PAYLOAD, '00DB');
      expect(submits()[2].conversationId).toBe('conv-1');
    });

    it('does not adopt a conversation id that arrives after a reset landed mid-flight', async () => {
      const client = make();
      let release!: () => void;
      sidebarImpl = () => new Promise<void>(resolve => (release = resolve));

      const pending = client.handOff(PAYLOAD);
      await new Promise(resolve => setImmediate(resolve));
      client.resetConversation();
      release();
      await pending;

      expect(client.hasConversation).toBe(false);
    });

    it('serializes overlapping hand-offs so the second continues the first conversation', async () => {
      const client = make();
      const [first, second] = await Promise.all([client.handOff(PAYLOAD), client.handOff(PAYLOAD)]);

      expect(first).toMatchObject({ delivered: true, isContinuation: false });
      expect(second).toMatchObject({ delivered: true, isContinuation: true });
      expect(submits()[1].conversationId).toBe('conv-1');
    });

    it('lets a later hand-off run after an earlier one failed', async () => {
      const client = make();
      respondWith({ version: 1, status: 'rejected', code: 'UNKNOWN' });
      await client.handOff(PAYLOAD);
      respondWith(accepted());
      await expect(client.handOff(PAYLOAD)).resolves.toMatchObject({ delivered: true });
    });
  });

  describe('transient misses', () => {
    it('retries a BUSY deferral under the same request id and succeeds', async () => {
      respondWith({ version: 1, status: 'deferred', reason: 'BUSY' }, accepted());
      const outcome = await make().handOff(PAYLOAD);

      expect(outcome).toMatchObject({ delivered: true, attempts: 2 });
      const [first, second] = submits();
      expect(second.requestId).toBe(first.requestId);
    });

    it('gives up with "busy" when Agentforce Vibes keeps answering BUSY', async () => {
      respondWith({ version: 1, status: 'deferred', reason: 'BUSY' });
      const outcome = await make().handOff(PAYLOAD);

      expect(outcome).toMatchObject({ delivered: false, reason: 'busy', deferReason: 'BUSY', attempts: 3 });
      expect(new Set(submits().map(request => request.requestId)).size).toBe(1);
    });

    it('gives up with "not-ready" when Agentforce Vibes keeps answering NOT_READY', async () => {
      respondWith({ version: 1, status: 'deferred', reason: 'NOT_READY' });
      const outcome = await make().handOff(PAYLOAD);

      expect(outcome).toMatchObject({ delivered: false, reason: 'not-ready', deferReason: 'NOT_READY' });
      // AFV answers NOT_READY while it starts up or when no default org resolves.
      const { userMessage } = outcome as { userMessage: string };
      expect(userMessage).toContain('default org');
      expect(userMessage).toContain('finished starting');
      expect(userMessage).not.toContain('Einstein');
    });

    it('retries a throw under the same request id', async () => {
      submitResults = [
        () => {
          throw new Error('boom');
        },
        () => accepted()
      ];
      const outcome = await make().handOff(PAYLOAD);

      expect(outcome).toMatchObject({ delivered: true, attempts: 2 });
      const [first, second] = submits();
      expect(second.requestId).toBe(first.requestId);
    });

    it('reports unreachable when the command exists but throws every time', async () => {
      submitResults = [
        () => {
          throw new Error('boom');
        }
      ];
      const outcome = await make().handOff(PAYLOAD);
      expect(outcome).toMatchObject({ delivered: false, reason: 'unreachable', attempts: 3 });
    });

    it('treats a command that never settles as a transient miss, bounded by the per-command cap', async () => {
      submitResults = [() => new Promise(() => undefined)];
      const outcome = await make({ commandTimeoutMs: 20 }).handOff(PAYLOAD);
      expect(outcome).toMatchObject({ delivered: false, reason: 'unreachable', attempts: 3 });
    });

    it('stops retrying when the overall deadline passes', async () => {
      submitResults = [() => new Promise(() => undefined)];
      const outcome = await make({ commandTimeoutMs: 1_000, deadlineMs: 30 }).handOff(PAYLOAD);

      expect(outcome.delivered).toBe(false);
      expect(outcome.attempts).toBeLessThan(3);
    });
  });

  describe('rejections', () => {
    it.each(['EMPTY_PROMPT', 'UNKNOWN'] as const)('is terminal and not retried for %s', async code => {
      respondWith({ version: 1, status: 'rejected', code });
      const outcome = await make().handOff(PAYLOAD);

      expect(outcome).toMatchObject({ delivered: false, reason: 'rejected', rejectCode: code, attempts: 1 });
      const { userMessage } = outcome as { userMessage: string };
      expect(userMessage).toContain(code);
      expect(userMessage).toContain('re-run the preview');
      expect(submits()).toHaveLength(1);
    });

    it('maps a rejection code it does not know to UNKNOWN', async () => {
      respondWith({ version: 1, status: 'rejected', code: 'SOMETHING_NEW' });
      const outcome = await make().handOff(PAYLOAD);
      expect(outcome).toMatchObject({ delivered: false, reason: 'rejected', rejectCode: 'UNKNOWN' });
    });

    it('counts DUPLICATE with an echoed conversation id as delivered and remembers the conversation', async () => {
      respondWith({ version: 1, status: 'rejected', code: 'DUPLICATE', conversationId: 'conv-9' });
      const client = make();
      const outcome = await client.handOff(PAYLOAD);

      expect(outcome).toMatchObject({ delivered: true, conversationId: 'conv-9' });
      await client.handOff(PAYLOAD);
      expect(submits()[1].conversationId).toBe('conv-9');
    });

    it('retries DUPLICATE without a conversation id under the same request id, then counts the echo', async () => {
      // AFV holds a bare DUPLICATE until the original's new conversation exists.
      respondWith(
        { version: 1, status: 'rejected', code: 'DUPLICATE' },
        { version: 1, status: 'rejected', code: 'DUPLICATE', conversationId: 'conv-9' }
      );
      const outcome = await make().handOff(PAYLOAD);

      expect(outcome).toMatchObject({ delivered: true, conversationId: 'conv-9', attempts: 2 });
      const [first, second] = submits();
      expect(second.requestId).toBe(first.requestId);
    });

    it('does not claim success when DUPLICATE never carries a conversation id', async () => {
      respondWith({ version: 1, status: 'rejected', code: 'DUPLICATE' });
      const outcome = await make().handOff(PAYLOAD);

      expect(outcome).toMatchObject({ delivered: false, reason: 'rejected', rejectCode: 'DUPLICATE', attempts: 3 });
      expect((outcome as { userMessage: string }).userMessage).toContain('Check the chat');
      expect(new Set(submits().map(request => request.requestId)).size).toBe(1);
    });
  });

  describe('a conversation Agentforce Vibes no longer has', () => {
    const gone = (code: 'CONVERSATION_NOT_FOUND' | 'CONVERSATION_EXPIRED'): unknown => ({
      version: 1,
      status: 'rejected',
      code
    });

    it.each(['CONVERSATION_NOT_FOUND', 'CONVERSATION_EXPIRED'] as const)(
      'retries once as a fresh conversation under a NEW request id on %s',
      async code => {
        const client = make();
        await client.handOff(PAYLOAD);
        respondWith(gone(code), accepted('conv-2'));

        const outcome = await client.handOff(PAYLOAD);

        expect(outcome).toMatchObject({
          delivered: true,
          conversationId: 'conv-2',
          isContinuation: true,
          freshRetry: true,
          attempts: 2
        });
        const [, stale, fresh] = submits();
        expect(stale.conversationId).toBe('conv-1');
        expect(fresh).not.toHaveProperty('conversationId');
        expect(fresh.requestId).not.toBe(stale.requestId);
      }
    );

    it('fails as rejected when the fresh retry is also told the conversation is gone', async () => {
      respondWith(gone('CONVERSATION_NOT_FOUND'));
      const outcome = await make().handOff(PAYLOAD);

      expect(outcome).toMatchObject({
        delivered: false,
        reason: 'rejected',
        rejectCode: 'CONVERSATION_NOT_FOUND',
        freshRetry: true,
        attempts: 2
      });
      expect(submits()).toHaveLength(2);
    });

    it('counts the fresh retry as a submit, so attempts matches what was sent', async () => {
      const client = make();
      await client.handOff(PAYLOAD);
      const before = submits().length;
      respondWith(gone('CONVERSATION_NOT_FOUND'), { version: 1, status: 'deferred', reason: 'BUSY' });

      const outcome = await client.handOff(PAYLOAD);

      // One rejected submit, the fresh one, and the two transient retries that follow it.
      expect(outcome).toMatchObject({ delivered: false, reason: 'busy', freshRetry: true });
      expect(outcome.attempts).toBe(4);
      expect(outcome.attempts).toBe(submits().length - before);
    });
  });

  describe('results it cannot trust', () => {
    it.each([
      ['undefined', undefined],
      ['null', null]
    ])('fails closed on %s: invoking the command proves nothing', async (_name, value) => {
      respondWith(value);
      const outcome = await make().handOff(PAYLOAD);

      expect(outcome).toMatchObject({ delivered: false, reason: 'unacknowledged', attempts: 1 });
      expect(submits()).toHaveLength(1);
    });

    it.each([
      ['a string', 'ok'],
      ['no version', { status: 'accepted', conversationId: 'x' }],
      ['version 0', { version: 0, status: 'accepted', conversationId: 'x' }],
      ['a non-numeric version', { version: '1', status: 'accepted', conversationId: 'x' }],
      ['a NaN version', { version: Number.NaN, status: 'accepted', conversationId: 'x' }],
      ['an unknown status', { version: 1, status: 'queued' }],
      ['a deferred reason it does not know', { version: 1, status: 'deferred', reason: 'RATE_LIMITED' }],
      ['a deferred result with no reason', { version: 1, status: 'deferred' }]
    ])('fails as unrecognized on %s, without retrying', async (_name, value) => {
      respondWith(value);
      const outcome = await make().handOff(PAYLOAD);
      expect(outcome).toMatchObject({ delivered: false, reason: 'unrecognized', attempts: 1 });
      expect(submits()).toHaveLength(1);
    });

    it('accepts a later contract version, since AFV only adds fields when it bumps the version', async () => {
      respondWith({ version: 2, status: 'accepted', conversationId: 'conv-2', somethingNew: true });
      const outcome = await make().handOff(PAYLOAD);
      expect(outcome).toMatchObject({ delivered: true, conversationId: 'conv-2' });
    });

    it('never rejects, even when the extension lookup itself throws', async () => {
      (vscode.extensions.getExtension as jest.Mock).mockImplementation(() => {
        throw new Error('host exploded');
      });
      const outcome = await make().handOff(PAYLOAD);
      expect(outcome.delivered).toBe(false);
    });
  });

  describe('cancellation', () => {
    it('sends nothing when the signal is already aborted', async () => {
      const controller = new AbortController();
      controller.abort();
      const outcome = await make().handOff(PAYLOAD, undefined, controller.signal);

      expect(outcome).toMatchObject({ delivered: false, reason: 'cancelled', attempts: 1 });
      expect((outcome as { userMessage: string }).userMessage).toContain('cancelled');
      expect(submits()).toHaveLength(0);
      expect(otherCommands()).toHaveLength(0);
    });

    it('does not submit when cancelled while Agentforce Vibes is starting', async () => {
      const controller = new AbortController();
      extension.isActive = false;
      activate.mockImplementation(async () => controller.abort());
      const outcome = await make().handOff(PAYLOAD, undefined, controller.signal);

      expect(outcome).toMatchObject({ delivered: false, reason: 'cancelled' });
      expect(submits()).toHaveLength(0);
    });

    it('cuts a backoff short and does not retry once cancelled', async () => {
      const controller = new AbortController();
      respondWith({ version: 1, status: 'deferred', reason: 'BUSY' });
      const started = Date.now();
      const pending = make({ retryBackoffMs: [60_000, 60_000] }).handOff(PAYLOAD, undefined, controller.signal);
      await new Promise(resolve => setImmediate(resolve));
      controller.abort();
      const outcome = await pending;

      expect(outcome).toMatchObject({ delivered: false, reason: 'cancelled', attempts: 2 });
      expect(submits()).toHaveLength(1);
      expect(Date.now() - started).toBeLessThan(5_000);
    });

    it('reports cancelled, not unreachable, when the abort lands during the last attempt', async () => {
      const controller = new AbortController();
      submitResults = [
        () => {
          throw new Error('boom');
        },
        () => {
          throw new Error('boom');
        },
        () => {
          controller.abort();
          throw new Error('boom');
        }
      ];
      const outcome = await make().handOff(PAYLOAD, undefined, controller.signal);
      expect(outcome).toMatchObject({ delivered: false, reason: 'cancelled', attempts: 3 });
    });

    it('still reports a submit AFV accepted before the abort as delivered', async () => {
      const controller = new AbortController();
      submitResults = [
        () => {
          controller.abort();
          return accepted('conv-5');
        }
      ];
      const client = make();
      const outcome = await client.handOff(PAYLOAD, undefined, controller.signal);

      expect(outcome).toMatchObject({ delivered: true, conversationId: 'conv-5' });
      expect(client.hasConversation).toBe(true);
    });

    it('does not cancel the next hand-off in the queue', async () => {
      const controller = new AbortController();
      controller.abort();
      const client = make();
      const [first, second] = await Promise.all([
        client.handOff(PAYLOAD, undefined, controller.signal),
        client.handOff(PAYLOAD)
      ]);

      expect(first).toMatchObject({ delivered: false, reason: 'cancelled' });
      expect(second).toMatchObject({ delivered: true });
    });
  });

  describe('logging', () => {
    it('never logs the prompt or the context', async () => {
      const logger = { debug: jest.fn(), warn: jest.fn() };
      respondWith({ version: 1, status: 'deferred', reason: 'BUSY' });
      await make({ logger }).handOff({ prompt: 'SECRET-PROMPT', context: 'SECRET-CONTEXT' });

      const logged = JSON.stringify([...logger.debug.mock.calls, ...logger.warn.mock.calls]);
      expect(logged).not.toContain('SECRET');
    });
  });
});

describe('isOlderThan', () => {
  it.each([
    ['4.38.2', '4.39.1', true],
    ['4.39.0', '4.39.1', true],
    ['3.99.99', '4.0.0', true],
    ['4.39.1', '4.39.1', false],
    ['4.40.0', '4.39.1', false],
    ['5.0.0', '4.39.1', false],
    ['4.39.1-beta.1', '4.39.1', false],
    ['4.39.2-rc', '4.39.1', false]
  ])('%s vs %s is %s', (version, minimum, expected) => {
    expect(isOlderThan(version, minimum)).toBe(expected);
  });

  it.each([[undefined], [null], [''], ['latest'], [42]])('is false for an unreadable version %p', version => {
    expect(isOlderThan(version, '4.39.1')).toBe(false);
  });
});

describe('getAfvVersion', () => {
  afterEach(() => {
    (vscode.extensions.getExtension as jest.Mock).mockReturnValue(undefined);
  });

  it('returns the version when it is a plain x.y.z', () => {
    (vscode.extensions.getExtension as jest.Mock).mockReturnValue({ packageJSON: { version: '4.40.0' } });
    expect(getAfvVersion()).toBe('4.40.0');
  });

  it.each([
    ['4.40.0-beta.1', '4.40.0'],
    ['4.40.0+build.7', '4.40.0'],
    ['4.40.0-https://example.test/?q=secret', '4.40.0'],
    ['4.40.0.9', '4.40.0']
  ])('returns only the x.y.z of %s, so nothing after it can reach telemetry', (version, expected) => {
    (vscode.extensions.getExtension as jest.Mock).mockReturnValue({ packageJSON: { version } });
    expect(getAfvVersion()).toBe(expected);
  });

  it('returns undefined when not installed or when the version is not a plain version', () => {
    expect(getAfvVersion()).toBeUndefined();
    (vscode.extensions.getExtension as jest.Mock).mockReturnValue({ packageJSON: { version: 'not a version' } });
    expect(getAfvVersion()).toBeUndefined();
    (vscode.extensions.getExtension as jest.Mock).mockReturnValue({ packageJSON: {} });
    expect(getAfvVersion()).toBeUndefined();
  });
});

describe('getAfvAvailability', () => {
  const installed = (version: unknown): void => {
    (vscode.extensions.getExtension as jest.Mock).mockImplementation((id: string) =>
      id === AFV_EXTENSION_ID ? { packageJSON: { version } } : undefined
    );
  };

  afterEach(() => {
    (vscode.extensions.getExtension as jest.Mock).mockReset();
    (vscode.extensions.getExtension as jest.Mock).mockReturnValue(undefined);
  });

  it('says not-installed when the extension is absent', () => {
    expect(getAfvAvailability()).toBe('not-installed');
  });

  it.each([['4.39.0'], ['4.38.9'], ['3.99.99']])('says too-old for %s, which predates submitPrompt', version => {
    installed(version);
    expect(getAfvAvailability()).toBe('too-old');
  });

  it.each([['4.39.1'], ['4.40.0'], ['5.0.0'], ['4.39.1-pre']])('says usable for %s', version => {
    installed(version);
    expect(getAfvAvailability()).toBe('usable');
  });

  it.each([[undefined], [''], ['latest']])(
    'says usable for an unreadable version %p, leaving the call to the click-time probe',
    version => {
      installed(version);
      expect(getAfvAvailability()).toBe('usable');
    }
  );

  it('never activates the extension or lists commands', () => {
    const activate = jest.fn();
    (vscode.extensions.getExtension as jest.Mock).mockReturnValue({
      isActive: false,
      activate,
      packageJSON: { version: '4.40.0' }
    });
    (vscode.commands.getCommands as jest.Mock).mockClear();
    getAfvAvailability();
    expect(activate).not.toHaveBeenCalled();
    expect(vscode.commands.getCommands).not.toHaveBeenCalled();
  });
});

describe('TOO_OLD_MESSAGE', () => {
  it('names both the pre-release and the stable version that first have submitPrompt', () => {
    expect(TOO_OLD_MESSAGE).toContain('4.39.1');
    expect(TOO_OLD_MESSAGE).toContain('4.40.0');
    expect(TOO_OLD_MESSAGE).not.toContain('—');
  });
});
