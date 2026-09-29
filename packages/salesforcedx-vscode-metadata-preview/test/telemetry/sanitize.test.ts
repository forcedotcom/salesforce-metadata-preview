import { coerceErrorMessage, sanitizeMessage, sanitizeProperties, TelemetryEvent } from '../../src/telemetry/sanitize';

describe('sanitizeMessage (no-PII guard)', () => {
  it('scrubs email addresses', () => {
    const out = sanitizeMessage('deploy failed for john.doe@example.com while saving');
    expect(out).toBe('deploy failed for [email] while saving');
    expect(out).not.toContain('john.doe');
    expect(out).not.toContain('@');
  });

  it('scrubs http(s) URLs including query/session tokens', () => {
    const out = sanitizeMessage('open https://my-org.my.salesforce.com/secur/frontdoor.jsp?sid=SECRETTOKEN now');
    expect(out).toBe('open [url] now');
    expect(out).not.toContain('SECRETTOKEN');
    expect(out).not.toContain('salesforce.com');
  });

  it('scrubs bare Salesforce hosts without a scheme', () => {
    expect(sanitizeMessage('host acme.my.salesforce.com refused')).toBe('host [url] refused');
    expect(sanitizeMessage('at foo.lightning.force.com here')).toBe('at [url] here');
  });

  it('scrubs POSIX home paths whose username contains a space (the sister-repo leak)', () => {
    const out = sanitizeMessage('cannot read /Users/John Doe/project/force-app/Foo.cls');
    expect(out).not.toContain('John');
    expect(out).not.toContain('Doe');
    expect(out).not.toContain('Foo.cls');
    expect(out).toContain('[path]');
  });

  it('scrubs Windows home paths whose username contains a space', () => {
    const out = sanitizeMessage('C:\\Users\\Jane Smith\\proj\\Bar.cls was not found');
    expect(out).not.toContain('Jane');
    expect(out).not.toContain('Smith');
    expect(out).not.toContain('Bar.cls');
    expect(out).toContain('[path]');
    expect(out).toContain('was not found');
  });

  it('scrubs generic absolute and ~ home paths', () => {
    expect(sanitizeMessage('missing /var/tmp/build/output.log entry')).toBe('missing [path] entry');
    expect(sanitizeMessage('see ~/notes/todo.txt please')).toBe('see [path] please');
  });

  it('scrubs the leading segment of a leading-RELATIVE path (no leading separator)', () => {
    // The leading segment of a relative path used to leak: the pattern started at
    // the first separator, so `ClientAcme/features/Secret.cls` became
    // `ClientAcme[path]`. It must now be scrubbed whole.
    const out = sanitizeMessage('deploy failed in ClientAcme/features/Secret.cls today');
    expect(out).not.toMatch(/ClientAcme|features|Secret\.cls/);
    expect(out).toContain('[path]');
    expect(out).toContain('deploy failed in');
    expect(out).toContain('today');
  });

  it('bounds a pathological input so the scrub cannot hang (ReDoS regression)', () => {
    // A long run of dotted tokens with no valid extension is the catastrophic-
    // backtracking case for the bare-filename pattern. The input pre-cap keeps the
    // whole chain fast regardless of input size; without it this hangs the host.
    const pathological = 'a.'.repeat(100000); // 200k chars
    const start = Date.now();
    const out = sanitizeMessage(pathological);
    const elapsedMs = Date.now() - start;
    expect(elapsedMs).toBeLessThan(1000);
    expect(out.length).toBeLessThanOrEqual(500);
  });

  it('scrubs interior directory names with spaces on a non-home path (GENERIC_PATH leak regression)', () => {
    const out = sanitizeMessage("ENOENT: open '/Volumes/Backups/Jane Smith/proj/x.cls'");
    expect(out).not.toMatch(/Jane|Smith|x\.cls/);
    expect(out).toContain('[path]');
  });

  it('scrubs a deep path with spaced folders without leaking the words after each space', () => {
    const out = sanitizeMessage('read /Users/me/Documents/Client Work/Acme Corp/force-app/Secret.cls failed');
    expect(out).not.toMatch(/Client|Work|Acme|Corp|Secret\.cls/);
    expect(out).toContain('[path]');
    expect(out).toContain('failed'); // trailing prose after the path is preserved
  });

  it('scrubs bare metadata filenames cited without a path', () => {
    expect(sanitizeMessage('Failed to parse MyFlow.flow-meta.xml')).toBe('Failed to parse [file]');
    expect(sanitizeMessage('error in Foo.cls at line 3')).toBe('error in [file] at line 3');
  });

  it('scrubs Salesforce API / component names', () => {
    expect(sanitizeMessage('Entity MySecret__c is invalid')).toBe('Entity [name] is invalid');
    expect(sanitizeMessage('missing My_Setting__mdt here')).toBe('missing [name] here');
    expect(sanitizeMessage("no field 'Account_Name__c'")).toContain('[name]');
  });

  it('scrubs 18- and 15-char Salesforce IDs', () => {
    const id18 = 'A'.repeat(18);
    const id15 = 'b'.repeat(15);
    expect(sanitizeMessage(`no access on ${id18} record`)).toBe('no access on [id] record');
    expect(sanitizeMessage(`legacy id ${id15} here`)).toBe('legacy id [id] here');
  });

  it('preserves a 64-char hex projectId (a non-PII default that rides the sanitized companion path)', () => {
    // The SHA-256 projectId is stamped on every event, including the sanitized
    // exception-companion (where defaultProps are scrubbed). It must survive: the
    // 15/18-char ID patterns are word-boundary anchored, so a continuous 64-char
    // run has no interior boundary at 15 or 18 chars and is never matched.
    const projectId = 'a3f1'.repeat(16); // 64 hex chars
    expect(projectId).toHaveLength(64);
    expect(sanitizeMessage(projectId)).toBe(projectId);
  });

  it('collapses whitespace and trims', () => {
    expect(sanitizeMessage('line1\n\n   line2\t\tline3   ')).toBe('line1 line2 line3');
  });

  it('truncates to 500 characters', () => {
    expect(sanitizeMessage('a'.repeat(600))).toHaveLength(500);
  });

  it('returns empty string for empty / nullish input', () => {
    expect(sanitizeMessage('')).toBe('');
    expect(sanitizeMessage(undefined as unknown as string)).toBe('');
  });

  it('scrubs several PII kinds in one message', () => {
    const out = sanitizeMessage(
      'user me@corp.io on org 001D000000ABCDEFGH failed deploy of /Users/Al Pal/app/X.cls via https://x.my.salesforce.com/a'
    );
    expect(out).not.toMatch(/me@corp|001D000000|Al Pal|X\.cls|salesforce\.com/);
    expect(out).toContain('[email]');
    expect(out).toContain('[id]');
    expect(out).toContain('[path]');
    expect(out).toContain('[url]');
  });
});

describe('sanitizeProperties', () => {
  it('sanitizes every value while preserving keys', () => {
    const out = sanitizeProperties({ phase: 'retry', where: '/Users/Bob Jones/x.cls' });
    expect(out.phase).toBe('retry');
    expect(out.where).toContain('[path]');
    expect(out.where).not.toMatch(/Bob|Jones|x\.cls/);
  });

  it('returns an empty object for an empty bag', () => {
    expect(sanitizeProperties({})).toEqual({});
  });
});

describe('coerceErrorMessage', () => {
  it('uses an Error message', () => {
    expect(coerceErrorMessage(new Error('boom'))).toBe('boom');
  });

  it('falls back to the Error name when the message is empty', () => {
    const err = new Error('');
    err.name = 'WeirdError';
    expect(coerceErrorMessage(err)).toBe('WeirdError');
  });

  it('passes a plain string through', () => {
    expect(coerceErrorMessage('just a string')).toBe('just a string');
  });

  it('JSON-stringifies a plain object', () => {
    expect(coerceErrorMessage({ code: 42 })).toBe('{"code":42}');
  });

  it('never throws on a circular object', () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(() => coerceErrorMessage(circular)).not.toThrow();
  });
});

describe('TelemetryEvent catalog', () => {
  it('uses stable, dotted, non-PII event names', () => {
    expect(TelemetryEvent.Requested).toBe('preview.requested');
    expect(TelemetryEvent.Completed).toBe('preview.completed');
    expect(TelemetryEvent.PipelineError).toBe('preview.pipelineError');
    for (const name of Object.values(TelemetryEvent)) {
      expect(name).toMatch(/^[a-z]+\.[a-zA-Z]+$/);
    }
  });
});
