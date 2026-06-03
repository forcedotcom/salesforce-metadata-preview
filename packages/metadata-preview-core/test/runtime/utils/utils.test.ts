import { convertTo15CharId, convertTo18CharId, formatTimeout } from '../../../src/runtime/utils/utils';

describe('utils', () => {
  describe('formatTimeout', () => {
    it('formats seconds only', () => {
      expect(formatTimeout(45000)).toBe('45 seconds');
      expect(formatTimeout(1000)).toBe('1 second');
    });

    it('formats minutes and seconds', () => {
      expect(formatTimeout(120000)).toBe('2 minutes');
      expect(formatTimeout(150000)).toBe('2 minutes 30 seconds');
      expect(formatTimeout(61000)).toBe('1 minute 1 second');
    });
  });

  describe('convertTo18CharId', () => {
    it('returns 18-char ids unchanged', () => {
      const id18 = '001A0000009z3ZIIAY';
      expect(convertTo18CharId(id18)).toBe(id18);
    });

    it('converts a valid 15-char id', () => {
      expect(convertTo18CharId('001A0000009z3ZI')).toBe('001A0000009z3ZIIAY');
    });

    it('throws for invalid id length', () => {
      expect(() => convertTo18CharId('short')).toThrow(
        'Invalid Salesforce ID length: 5. Expected 15 or 18 characters.'
      );
    });
  });

  describe('convertTo15CharId', () => {
    it('returns 15-char ids unchanged', () => {
      expect(convertTo15CharId('001A0000009z3ZI')).toBe('001A0000009z3ZI');
    });

    it('drops the checksum suffix of an 18-char id', () => {
      expect(convertTo15CharId('001A0000009z3ZIIAY')).toBe('001A0000009z3ZI');
    });

    it('throws for invalid id length', () => {
      expect(() => convertTo15CharId('short')).toThrow(
        'Invalid Salesforce ID length: 5. Expected 15 or 18 characters.'
      );
    });
  });
});
