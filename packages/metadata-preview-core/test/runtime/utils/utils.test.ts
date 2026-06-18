import { convertTo15CharId, convertTo18CharId, formatTimeout, scrubSecrets } from '../../../src/runtime/utils/utils';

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

  describe('scrubSecrets', () => {
    const TOKEN = '00Dxx0000001gPa!AQEAQABc123.def456-ghi_789';

    it('redacts an access_token= query param', () => {
      const scrubbed = scrubSecrets(`GET /services/oauth2/token?access_token=${TOKEN}&foo=bar failed`);
      expect(scrubbed).toBe('GET /services/oauth2/token?access_token=REDACTED&foo=bar failed');
      expect(scrubbed).not.toContain(TOKEN);
    });

    it('redacts a refresh_token= query param', () => {
      const scrubbed = scrubSecrets(`POST /token grant_type=refresh_token&refresh_token=${TOKEN} -> 400`);
      expect(scrubbed).toBe('POST /token grant_type=refresh_token&refresh_token=REDACTED -> 400');
      expect(scrubbed).not.toContain(TOKEN);
    });

    it('redacts a sid= frontdoor query param', () => {
      const scrubbed = scrubSecrets(`https://x.my.salesforce.com/secur/frontdoor.jsp?sid=${TOKEN}&retURL=/`);
      expect(scrubbed).toBe('https://x.my.salesforce.com/secur/frontdoor.jsp?sid=REDACTED&retURL=/');
      expect(scrubbed).not.toContain(TOKEN);
    });

    it('redacts a Bearer token echoed from an Authorization header', () => {
      const scrubbed = scrubSecrets(`401 Unauthorized (Authorization: Bearer ${TOKEN})`);
      expect(scrubbed).toBe('401 Unauthorized (Authorization: Bearer REDACTED)');
      expect(scrubbed).not.toContain(TOKEN);
    });

    it('redacts every occurrence and is case-insensitive on the key', () => {
      const scrubbed = scrubSecrets(`access_token=${TOKEN} and ACCESS_TOKEN=${TOKEN}`);
      expect(scrubbed).toBe('access_token=REDACTED and ACCESS_TOKEN=REDACTED');
    });

    it('is a no-op for a message with no token-shaped substring', () => {
      const msg = 'INVALID_SESSION_ID: Session expired or invalid';
      expect(scrubSecrets(msg)).toBe(msg);
    });

    it('only redacts a standalone sid= param, not a longer key ending in "sid"', () => {
      // The \b before `sid=` keeps an unrelated param like `consider_sid=` (or
      // `clientsid=`) from being treated as a frontdoor session id.
      const msg = 'request rejected: consider_sid=true';
      expect(scrubSecrets(msg)).toBe(msg);
    });
  });
});
