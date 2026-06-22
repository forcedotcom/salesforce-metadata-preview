import * as vscode from 'vscode';
import { VSCodeLogger } from '../../src/adapters/vscodeLogger';

const createChannel = (): vscode.OutputChannel => {
  const channel = {
    appendLine: jest.fn(),
    show: jest.fn(),
    dispose: jest.fn()
  } as unknown as vscode.OutputChannel;
  return channel;
};

describe('VSCodeLogger', () => {
  it('writes [INFO] lines to the channel', () => {
    const channel = createChannel();
    const logger = new VSCodeLogger(channel);
    logger.info('hello');
    expect(channel.appendLine as jest.Mock).toHaveBeenCalledWith(expect.stringContaining('[INFO] hello'));
  });

  it('writes [DEBUG] lines to the channel', () => {
    const channel = createChannel();
    const logger = new VSCodeLogger(channel);
    logger.debug('details');
    expect(channel.appendLine as jest.Mock).toHaveBeenCalledWith(expect.stringContaining('[DEBUG] details'));
  });

  it('writes [WARN] lines to the channel', () => {
    const channel = createChannel();
    const logger = new VSCodeLogger(channel);
    logger.warn('careful');
    expect(channel.appendLine as jest.Mock).toHaveBeenCalledWith(expect.stringContaining('[WARN] careful'));
  });

  it('writes [ERROR] lines including the error object', () => {
    const channel = createChannel();
    const logger = new VSCodeLogger(channel);
    // Use a plain object with a `message` field so JSON.stringify preserves it.
    // Error instances stringify to {} because their fields are non-enumerable;
    // the production code passes args through JSON.stringify, so the test
    // models that contract directly.
    logger.error('failed', { message: 'boom' });
    const call = (channel.appendLine as jest.Mock).mock.calls[0][0];
    expect(call).toContain('[ERROR] failed');
    expect(call).toContain('boom');
  });

  it('writes [ERROR] lines without an error object', () => {
    const channel = createChannel();
    const logger = new VSCodeLogger(channel);
    logger.error('failed');
    expect(channel.appendLine as jest.Mock).toHaveBeenCalledWith(expect.stringContaining('[ERROR] failed'));
  });

  it('child() returns an ILogger that shares the channel and prepends the component tag', () => {
    const channel = createChannel();
    const parent = new VSCodeLogger(channel);
    const child = parent.child('Sub');
    child.info('child message');
    expect(channel.appendLine as jest.Mock).toHaveBeenCalledWith(expect.stringContaining('[INFO] [Sub] child message'));
  });

  it('child() accumulates nested tags (outermost first)', () => {
    const channel = createChannel();
    const logger = new VSCodeLogger(channel).child('OrgManager').child('createOrg');
    logger.info('nested');
    expect(channel.appendLine as jest.Mock).toHaveBeenCalledWith(
      expect.stringContaining('[INFO] [OrgManager] [createOrg] nested')
    );
  });

  it('handles unstringifiable arguments without throwing', () => {
    const channel = createChannel();
    const logger = new VSCodeLogger(channel);
    const circular: any = {};
    circular.self = circular;
    expect(() => logger.info('cyclic', circular)).not.toThrow();
  });

  it('serializes object args as JSON', () => {
    const channel = createChannel();
    const logger = new VSCodeLogger(channel);
    logger.info('msg', { a: 1 });
    expect(channel.appendLine as jest.Mock).toHaveBeenCalledWith(expect.stringContaining('"a":1'));
  });
});
