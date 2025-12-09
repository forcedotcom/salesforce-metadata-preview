/*
 * Copyright (c) 2020, salesforce.com, inc.
 * All rights reserved.
 * Licensed under the BSD 3-Clause license.
 * For full license text, see LICENSE.txt file in the repo root or https://opensource.org/licenses/BSD-3-Clause
 */

import { code2ProtocolConverter } from '../../../src/languageClients/conversion';

describe('conversion', () => {
  describe('code2ProtocolConverter', () => {
    let originalPlatform: string;

    beforeEach(() => {
      originalPlatform = process.platform;
    });

    afterEach(() => {
      Object.defineProperty(process, 'platform', {
        value: originalPlatform
      });
    });

    it('should convert URI on Windows platform', () => {
      Object.defineProperty(process, 'platform', {
        value: 'win32'
      });

      const vsUri = {
        toString: jest.fn().mockReturnValue('file:///C%3A/path/to/file.ts')
      } as any;

      const result = code2ProtocolConverter(vsUri);

      expect(result).toBeDefined();
      expect(typeof result).toBe('string');
      // On Windows, the first %3A should be replaced with :
      expect(result).toBe('file:///C:/path/to/file.ts');
    });

    it('should convert URI on non-Windows platform', () => {
      Object.defineProperty(process, 'platform', {
        value: 'darwin'
      });

      const vsUri = {
        toString: jest.fn().mockReturnValue('file:///path/to/file.ts')
      } as any;

      const result = code2ProtocolConverter(vsUri);

      expect(result).toBeDefined();
      expect(typeof result).toBe('string');
      expect(result).toBe('file:///path/to/file.ts');
    });

    it('should convert URI on Linux platform', () => {
      Object.defineProperty(process, 'platform', {
        value: 'linux'
      });

      const vsUri = {
        toString: jest.fn().mockReturnValue('file:///home/user/workspace/file.ts')
      } as any;

      const result = code2ProtocolConverter(vsUri);

      expect(result).toBe('file:///home/user/workspace/file.ts');
    });

    it('should handle special characters in URI', () => {
      Object.defineProperty(process, 'platform', {
        value: 'darwin'
      });

      const vsUri = {
        toString: jest.fn().mockReturnValue('file:///path/with%20spaces/file.ts')
      } as any;

      const result = code2ProtocolConverter(vsUri);

      expect(result).toBeDefined();
      expect(result).toContain('file://');
    });
  });
});
