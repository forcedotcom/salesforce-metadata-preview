import { decodeBase64 } from '../../../../../src/runtime/orchestrator/steps/seedData/decodeBase64';

const viaBuffer = (b64: string) => Array.from(Buffer.from(b64, 'base64'));

describe('decodeBase64', () => {
  it('returns empty for empty string', () => {
    expect(decodeBase64('')).toEqual(new Uint8Array(0));
  });
  it.each([
    ['QQ==', [0x41]],
    ['QQ', [0x41]],
    ['QUI=', [0x41, 0x42]],
    ['QUI', [0x41, 0x42]],
    ['QUJD', [0x41, 0x42, 0x43]],
    ['gA==', [0x80]],
    ['QA==', [0x40]],
    ['wA==', [0xc0]]
  ])('decodes %s', (input, bytes) => {
    expect(Array.from(decodeBase64(input))).toEqual(bytes);
  });
  it('skips invalid characters like Buffer', () => {
    for (const s of ['QU JD', 'QU\nJD', 'Q*UJD', 'QUJD====', 'Q']) {
      expect(Array.from(decodeBase64(s))).toEqual(viaBuffer(s));
    }
  });
  it('matches Buffer over random byte arrays', () => {
    let seed = 12345;
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff);
    for (let t = 0; t < 500; t++) {
      const arr = Uint8Array.from({ length: rnd() % 40 }, () => rnd() & 0xff);
      const b64 = Buffer.from(arr).toString('base64');
      expect(Array.from(decodeBase64(b64))).toEqual(Array.from(arr));
      const unpadded = b64.replace(/=+$/, '');
      expect(Array.from(decodeBase64(unpadded))).toEqual(viaBuffer(unpadded));
    }
  });
});
