import { escapeSoql } from '../../src/sdk/soql';

describe('escapeSoql', () => {
  it('leaves a plain value unchanged', () => {
    expect(escapeSoql('MyApp')).toBe('MyApp');
  });

  it('escapes single quotes', () => {
    expect(escapeSoql("Test'App")).toBe("Test\\'App");
  });

  it('escapes a backslash before the quote so a trailing backslash cannot break out of the literal', () => {
    // Without escaping the backslash first, `Bad\'` would become `Bad\\'`, whose
    // doubled backslash leaves the appended closing quote unescaped.
    expect(escapeSoql("Bad\\'App")).toBe("Bad\\\\\\'App");
  });

  it('escapes a lone trailing backslash', () => {
    expect(escapeSoql('Foo\\')).toBe('Foo\\\\');
  });
});
