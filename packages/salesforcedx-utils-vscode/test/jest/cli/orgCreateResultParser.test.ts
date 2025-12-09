/*
 * Copyright (c) 2024, salesforce.com, inc.
 * All rights reserved.
 * Licensed under the BSD 3-Clause license.
 * For full license text, see LICENSE.txt file in the repo root or https://opensource.org/licenses/BSD-3-Clause
 */

import {
  OrgCreateResultParser,
  OrgCreateSuccessResult,
  OrgCreateErrorResult
} from '../../../src/cli/orgCreateResultParser';

describe('OrgCreateResultParser', () => {
  describe('successful org create', () => {
    it('should parse successful org create result', () => {
      const stdout = JSON.stringify({
        status: 0,
        result: {
          orgId: '00D1234567890ABC',
          username: 'test@example.com'
        }
      });

      const parser = new OrgCreateResultParser(stdout);

      expect(parser.createIsSuccessful()).toBe(true);
      const result = parser.getResult() as OrgCreateSuccessResult;
      expect(result.status).toBe(0);
      expect(result.result.orgId).toBe('00D1234567890ABC');
      expect(result.result.username).toBe('test@example.com');
    });

    it('should handle stdout with extra whitespace', () => {
      const stdout = `
      
      ${JSON.stringify({
        status: 0,
        result: {
          orgId: '00D1234567890ABC',
          username: 'test@example.com'
        }
      })}
      
      `;

      const parser = new OrgCreateResultParser(stdout);

      expect(parser.createIsSuccessful()).toBe(true);
    });
  });

  describe('failed org create', () => {
    it('should parse error result', () => {
      const stdout = JSON.stringify({
        status: 1,
        name: 'OrgCreateError',
        message: 'Failed to create org',
        exitCode: 1,
        commandName: 'org:create',
        stack: 'Error stack trace',
        warnings: []
      });

      const parser = new OrgCreateResultParser(stdout);

      expect(parser.createIsSuccessful()).toBe(false);
      const result = parser.getResult() as OrgCreateErrorResult;
      expect(result.status).toBe(1);
      expect(result.name).toBe('OrgCreateError');
      expect(result.message).toBe('Failed to create org');
      expect(result.exitCode).toBe(1);
    });

    it('should handle error result with warnings', () => {
      const stdout = JSON.stringify({
        status: 1,
        name: 'OrgCreateError',
        message: 'Failed to create org',
        exitCode: 1,
        commandName: 'org:create',
        stack: 'Error stack trace',
        warnings: ['Warning 1', 'Warning 2']
      });

      const parser = new OrgCreateResultParser(stdout);

      expect(parser.createIsSuccessful()).toBe(false);
      const result = parser.getResult() as OrgCreateErrorResult;
      expect(result.warnings).toHaveLength(2);
    });
  });

  describe('invalid input', () => {
    it('should not throw error for empty stdout but createIsSuccessful returns false', () => {
      const parser = new OrgCreateResultParser('');
      expect(parser.createIsSuccessful()).toBe(false);
    });

    it('should throw error for invalid JSON', () => {
      expect(() => new OrgCreateResultParser('not valid json')).toThrow('Error parsing org create result');
    });

    it('should throw error with correct error name', () => {
      try {
        new OrgCreateResultParser('invalid');
        fail('Should have thrown error');
      } catch (error: any) {
        expect(error.name).toBe('OrgCreateParserFail');
      }
    });

    it('should handle malformed JSON', () => {
      const malformedJson = '{"status": 0, "result": {';
      expect(() => new OrgCreateResultParser(malformedJson)).toThrow('Error parsing org create result');
    });
  });

  describe('edge cases', () => {
    it('should handle null result', () => {
      const stdout = JSON.stringify({
        status: 1,
        result: null
      });

      const parser = new OrgCreateResultParser(stdout);

      expect(parser.createIsSuccessful()).toBe(false);
    });

    it('should handle missing fields in result', () => {
      const stdout = JSON.stringify({
        status: 0,
        result: {}
      });

      const parser = new OrgCreateResultParser(stdout);

      expect(parser.createIsSuccessful()).toBe(true);
      const result = parser.getResult() as OrgCreateSuccessResult;
      expect(result.result).toBeDefined();
    });
  });
});
