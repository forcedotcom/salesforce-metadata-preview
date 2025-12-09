/*
 * Copyright (c) 2020, salesforce.com, inc.
 * All rights reserved.
 * Licensed under the BSD 3-Clause license.
 * For full license text, see LICENSE.txt file in the repo root or https://opensource.org/licenses/BSD-3-Clause
 */

import {
  isInteger,
  isIntegerInRange,
  isAlphaNumString,
  isRecordIdFormat,
  isAlphaNumSpaceString
} from '../../../src/helpers/validations';

describe('validations', () => {
  describe('isInteger', () => {
    it('should return true for valid integer string', () => {
      expect(isInteger('123')).toBe(true);
      expect(isInteger('0')).toBe(true);
      expect(isInteger('9999')).toBe(true);
    });

    it('should return false for non-integer strings', () => {
      expect(isInteger('12.5')).toBe(false);
      expect(isInteger('abc')).toBe(false);
      expect(isInteger('12a')).toBe(false);
      expect(isInteger('')).toBe(false);
    });

    it('should return false for undefined', () => {
      expect(isInteger(undefined)).toBe(false);
    });
  });

  describe('isIntegerInRange', () => {
    it('should return true for integer within range', () => {
      expect(isIntegerInRange('5', [1, 10])).toBe(true);
      expect(isIntegerInRange('1', [1, 10])).toBe(true);
      expect(isIntegerInRange('10', [1, 10])).toBe(true);
    });

    it('should return false for integer outside range', () => {
      expect(isIntegerInRange('0', [1, 10])).toBe(false);
      expect(isIntegerInRange('11', [1, 10])).toBe(false);
      expect(isIntegerInRange('-5', [1, 10])).toBe(false);
    });

    it('should return false for non-integer or undefined', () => {
      expect(isIntegerInRange('abc', [1, 10])).toBe(false);
      expect(isIntegerInRange(undefined, [1, 10])).toBe(false);
    });
  });

  describe('isAlphaNumString', () => {
    it('should return true for valid alphanumeric strings', () => {
      expect(isAlphaNumString('abc123')).toBe(true);
      expect(isAlphaNumString('Test_123')).toBe(true);
      expect(isAlphaNumString('myVar')).toBe(true);
    });

    it('should return false for invalid strings', () => {
      expect(isAlphaNumString('test-value')).toBe(false);
      expect(isAlphaNumString('test value')).toBe(false);
      expect(isAlphaNumString('')).toBe(false);
      expect(isAlphaNumString(undefined)).toBe(false);
    });
  });

  describe('isRecordIdFormat', () => {
    it('should return true for valid 15-character Salesforce ID', () => {
      expect(isRecordIdFormat('001000000000001', '001')).toBe(true);
    });

    it('should return true for valid 18-character Salesforce ID', () => {
      expect(isRecordIdFormat('001000000000001AAA', '001')).toBe(true);
    });

    it('should return false for ID with wrong prefix', () => {
      expect(isRecordIdFormat('002000000000001', '001')).toBe(false);
    });

    it('should return false for ID with wrong length', () => {
      expect(isRecordIdFormat('0010000000000', '001')).toBe(false);
      expect(isRecordIdFormat('001000000000001AA', '001')).toBe(false);
    });

    it('should return false for non-alphanumeric ID', () => {
      expect(isRecordIdFormat('001-0000000000', '001')).toBe(false);
    });
  });

  describe('isAlphaNumSpaceString', () => {
    it('should return true for valid alphanumeric strings with spaces', () => {
      expect(isAlphaNumSpaceString('Hello World')).toBe(true);
      expect(isAlphaNumSpaceString('Test 123')).toBe(true);
      expect(isAlphaNumSpaceString('SingleWord')).toBe(true);
    });

    it('should return false for strings with special characters', () => {
      expect(isAlphaNumSpaceString('test-value')).toBe(false);
      expect(isAlphaNumSpaceString('test@email')).toBe(false);
    });

    it('should return false for undefined or empty', () => {
      expect(isAlphaNumSpaceString(undefined)).toBe(false);
    });

    it('should handle multiple spaces correctly', () => {
      expect(isAlphaNumSpaceString('word  word')).toBe(true);
      expect(isAlphaNumSpaceString('word   word')).toBe(true);
    });
  });
});
