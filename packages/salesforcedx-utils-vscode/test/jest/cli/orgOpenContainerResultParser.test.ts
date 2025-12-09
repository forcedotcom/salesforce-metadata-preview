/*
 * Copyright (c) 2024, salesforce.com, inc.
 * All rights reserved.
 * Licensed under the BSD 3-Clause license.
 * For full license text, see LICENSE.txt file in the repo root or https://opensource.org/licenses/BSD-3-Clause
 */

import {
  OrgOpenContainerResultParser,
  OrgOpenSuccessResult,
  OrgOpenErrorResult
} from '../../../src/cli/orgOpenContainerResultParser';

describe('OrgOpenContainerResultParser', () => {
  describe('successful org open', () => {
    it('should parse successful org open result', () => {
      const stdout = JSON.stringify({
        status: 0,
        result: {
          orgId: '00D1234567890ABC',
          url: 'https://example.salesforce.com',
          username: 'test@example.com'
        }
      });

      const parser = new OrgOpenContainerResultParser(stdout);

      expect(parser.openIsSuccessful()).toBe(true);
      const result = parser.getResult() as OrgOpenSuccessResult;
      expect(result.status).toBe(0);
      expect(result.result.orgId).toBe('00D1234567890ABC');
      expect(result.result.url).toBe('https://example.salesforce.com');
      expect(result.result.username).toBe('test@example.com');
    });

    it('should handle stdout with extra content before JSON', () => {
      const stdout = `Some log output
      Opening org...
      ${JSON.stringify({
        status: 0,
        result: {
          orgId: '00D1234567890ABC',
          url: 'https://example.salesforce.com',
          username: 'test@example.com'
        }
      })}`;

      const parser = new OrgOpenContainerResultParser(stdout);

      expect(parser.openIsSuccessful()).toBe(true);
    });

    it('should handle stdout with extra content after JSON', () => {
      const stdout = `${JSON.stringify({
        status: 0,
        result: {
          orgId: '00D1234567890ABC',
          url: 'https://example.salesforce.com',
          username: 'test@example.com'
        }
      })}
      Additional log output
      More content`;

      const parser = new OrgOpenContainerResultParser(stdout);

      expect(parser.openIsSuccessful()).toBe(true);
    });
  });

  describe('failed org open', () => {
    it('should parse error result', () => {
      const stdout = JSON.stringify({
        status: 1,
        name: 'OrgOpenError',
        message: 'Failed to open org',
        exitCode: 1,
        commandName: 'org:open',
        stack: 'Error stack trace',
        warnings: []
      });

      const parser = new OrgOpenContainerResultParser(stdout);

      expect(parser.openIsSuccessful()).toBe(false);
      const result = parser.getResult() as OrgOpenErrorResult;
      expect(result.status).toBe(1);
      expect(result.name).toBe('OrgOpenError');
      expect(result.message).toBe('Failed to open org');
      expect(result.exitCode).toBe(1);
    });

    it('should handle error result with warnings', () => {
      const stdout = JSON.stringify({
        status: 1,
        name: 'OrgOpenError',
        message: 'Failed to open org',
        exitCode: 1,
        commandName: 'org:open',
        stack: 'Error stack trace',
        warnings: ['Warning 1', 'Warning 2']
      });

      const parser = new OrgOpenContainerResultParser(stdout);

      expect(parser.openIsSuccessful()).toBe(false);
      const result = parser.getResult() as OrgOpenErrorResult;
      expect(result.warnings).toHaveLength(2);
    });
  });

  describe('invalid input', () => {
    it('should throw error for empty stdout', () => {
      expect(() => new OrgOpenContainerResultParser('')).toThrow('Error parsing org open result');
    });

    it('should throw error for invalid JSON', () => {
      expect(() => new OrgOpenContainerResultParser('not valid json')).toThrow('Error parsing org open result');
    });

    it('should throw error with correct error name', () => {
      try {
        new OrgOpenContainerResultParser('invalid');
        fail('Should have thrown error');
      } catch (error: any) {
        expect(error.name).toBe('OrgOpenContainerParserFail');
      }
    });

    it('should handle stdout without JSON braces', () => {
      const stdout = 'no json here';
      expect(() => new OrgOpenContainerResultParser(stdout)).toThrow('Error parsing org open result');
    });
  });

  describe('edge cases', () => {
    it('should handle null result', () => {
      const stdout = JSON.stringify({
        status: 1,
        result: null
      });

      const parser = new OrgOpenContainerResultParser(stdout);

      expect(parser.openIsSuccessful()).toBe(false);
    });

    it('should handle missing fields in result', () => {
      const stdout = JSON.stringify({
        status: 0,
        result: {}
      });

      const parser = new OrgOpenContainerResultParser(stdout);

      expect(parser.openIsSuccessful()).toBe(true);
      const result = parser.getResult() as OrgOpenSuccessResult;
      expect(result.result).toBeDefined();
    });
  });
});
