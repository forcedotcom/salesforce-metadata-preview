import {
  findSharedFailure,
  parseFailingRefs
} from '../../../../../src/runtime/orchestrator/steps/seedData/seedSharedFailure';

const TRIG = 'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY';
const FLOW = 'CANNOT_EXECUTE_FLOW_TRIGGER';

describe('parseFailingRefs', () => {
  it.each([
    [
      'CarTrigger: execution of BeforeInsert\n\ncaused by: System.NullPointerException: Attempt to de-reference a null object\n\nTrigger.CarTrigger: line 4, column 1',
      'CarTrigger'
    ],
    ['CarTrigger: System.LimitException: Apex CPU time limit exceeded', 'CarTrigger'],
    ['CarTrigger: System.LimitException: Too many SOQL queries: 101', 'CarTrigger'],
    ['CarTrigger: System.LimitException: Apex heap size too large: 6291556', 'CarTrigger'],
    ['ADM_WorkTrigger: System.LimitException: Too many query rows: 50001', 'ADM_WorkTrigger'],
    [
      'goc.LockActivityTrigger: execution of BeforeInsert\n\ncaused by: System.NullPointerException: Attempt to de-reference a null object\n\n(goc)',
      'goc.LockActivityTrigger'
    ],
    [
      'Trigger.vlocity_cmt.OrchestrationItemWorkingSetTrigger: line 24, column 1',
      'vlocity_cmt.OrchestrationItemWorkingSetTrigger'
    ],
    [
      'Apex trigger CarTrigger caused an unexpected exception, contact your administrator: CarTrigger: execution of AfterUpdate caused by: System.NullPointerException: Attempt to de-reference a null object: ()',
      'CarTrigger'
    ],
    [
      'CarTrigger: execution of AfterInsert\n\ncaused by: System.DmlException: Insert failed. First exception on row 0; first error: MIXED_DML_OPERATION, DML operation on setup object is not permitted: User, original object: Car__c: []\n\nTrigger.CarTrigger: line 7, column 1',
      'CarTrigger'
    ],
    [
      'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY:CarTrigger: execution of AfterInsert caused by: System.DmlException: Update failed.',
      'CarTrigger'
    ]
  ])('names a trigger in %p', (message, name) => {
    expect(parseFailingRefs(message, TRIG)[0]).toEqual({ kind: 'trigger', name });
  });

  it('collects every class frame, splitting dotted names and dropping the method', () => {
    const message =
      'CarTrigger: execution of AfterInsert\n\ncaused by: System.NullPointerException: x\n\nClass.CarService.publish: line 12, column 1\nClass.Outer.Inner.run: line 30, column 1\nClass.ns.Svc.go: line 5, column 1\nTrigger.CarTrigger: line 3, column 1';
    expect(parseFailingRefs(message, TRIG)).toEqual([
      { kind: 'trigger', name: 'CarTrigger' },
      { kind: 'class', names: ['CarService'] },
      { kind: 'class', names: ['Outer', 'Inner'] },
      { kind: 'class', names: ['ns', 'Svc'] }
    ]);
  });

  it.each([
    [
      'We can\'t save this record because the "Car After Save" process failed. Give your Salesforce admin these details. An unhandled fault has occurred in this flow',
      'Car After Save'
    ],
    [
      'We can’t save this record because the “Car - Set Status” process failed. Give your Salesforce admin these details. <b>An unhandled fault has occurred in this flow</b><br>An unhandled fault has occurred while processing the flow.  Error ID: 779507107-9294703 (-1780506623)',
      'Car - Set Status'
    ],
    [
      'We can\'t save this record because the "Car_After_Save" process failed. An Apex error occurred: System.LimitException: Apex CPU time limit exceeded\n Error ID: 1205862329-135998 (1302296370)',
      'Car_After_Save'
    ],
    [
      'We cannot save this record because an error occurred in the process “Car After Save.” Provide these details to your Salesforce administrator. An error has occurred.',
      'Car After Save'
    ]
  ])('names a flow label in %p', (message, label) => {
    expect(parseFailingRefs(message, FLOW)).toEqual([{ kind: 'flowLabel', label }]);
  });

  it('returns nothing when no name is in the message', () => {
    const none: Array<[string, string]> = [
      [TRIG, 'Car must have a VIN'],
      [TRIG, 'Required fields are missing: [Name]'],
      [TRIG, 'unable to obtain exclusive access to this record'],
      [
        TRIG,
        'Too many retries of batch save in the presence of Apex triggers with failures: when triggers are present partial save requires that some subset of rows save without any errors in order to avoid inconsistent side effects from those triggers. Number of retries: 2'
      ],
      [FLOW, 'FLOW_EXCEPTION: We hit a snag'],
      [
        FLOW,
        "The record couldn't be saved because it failed to trigger a flow. A flow trigger failed to execute the flow with version ID 301Hp000000AbCdIAK."
      ],
      [TRIG, 'FLOW_EXCEPTION: We hit a snag'],
      [TRIG, ''],
      [TRIG, 'CarService.run: line 12, column 3']
    ];
    for (const [code, message] of none) expect(parseFailingRefs(message, code)).toEqual([]);
  });

  it('gates by status code', () => {
    const trigger = 'CarTrigger: execution of BeforeInsert caused by: x\nClass.Svc.run: line 3, column 1';
    const flow = 'because the "Car After Save" process failed';
    expect(parseFailingRefs(trigger, TRIG)).toHaveLength(2);
    expect(parseFailingRefs(trigger, FLOW)).toEqual([]);
    expect(parseFailingRefs(flow, FLOW)).toHaveLength(1);
    expect(parseFailingRefs(flow, TRIG)).toEqual([]);
    for (const code of ['FIELD_CUSTOM_VALIDATION_EXCEPTION', 'UNABLE_TO_LOCK_ROW', 'FLOW_EXCEPTION', undefined]) {
      expect(parseFailingRefs(trigger, code)).toEqual([]);
      expect(parseFailingRefs(flow, code)).toEqual([]);
    }
  });

  describe('HTML tags in a flow message', () => {
    const flow = (text: string) => parseFailingRefs(text, FLOW);
    it('strips balanced tags', () => {
      expect(flow('because the "Car <b>After</b> Save" process failed')).toEqual([
        { kind: 'flowLabel', label: 'Car After Save' }
      ]);
    });
    it('keeps a stray "<" from eating the text up to the next tag', () => {
      expect(flow('x < y because the "Car After Save" process failed <b>fault</b>')).toEqual([
        { kind: 'flowLabel', label: 'Car After Save' }
      ]);
    });
    it('strips only the innermost tag of a nested "<<b>>"', () => {
      const refs = flow('because the "Car <<b>>After Save" process failed');
      expect(refs).toHaveLength(1);
      expect(refs[0]).toMatchObject({ kind: 'flowLabel', label: expect.stringContaining('After Save') });
    });
    it('finishes fast on 100k "<" with no closing ">"', () => {
      const started = Date.now();
      flow(`${'<'.repeat(100_000)} because the "Car After Save" process failed`);
      expect(Date.now() - started).toBeLessThan(200);
    });
  });
});

describe('findSharedFailure', () => {
  const components = new Map([
    ['cartrigger', new Set(['Car__c', 'Boat__c', 'Lot__c'])],
    ['solo', new Set(['Car__c'])],
    ['outer', new Set(['Car__c', 'Dock__c'])],
    ['inner', new Set(['Car__c', 'Pier__c'])],
    ['car_after_save', new Set(['Car__c', 'Boat__c'])]
  ]);
  const flowLabels = new Map([['car after save', new Set(['car_after_save'])]]);
  const fail = (message: string, code: string | undefined = TRIG) => [
    { index: 0, op: 'insert' as const, code, message }
  ];
  const base = {
    object: 'Car__c',
    pending: ['Boat__c', 'Other__c', 'Lot__c', 'Dock__c', 'Pier__c'],
    components,
    flowLabels
  };
  const trig = (name: string) => `${name}: execution of BeforeInsert caused by: x`;

  it('skips pending objects the component also runs on', () => {
    const out = findSharedFailure({ ...base, failures: fail(trig('CarTrigger')) });
    expect(out?.components).toEqual([{ kind: 'trigger', name: 'CarTrigger' }]);
    expect(out?.skipped).toEqual([
      { object: 'Boat__c', reason: 'shared-failure with trigger CarTrigger' },
      { object: 'Lot__c', reason: 'shared-failure with trigger CarTrigger' }
    ]);
  });
  it('is case-insensitive on names', () => {
    expect(findSharedFailure({ ...base, failures: fail(trig('CARTRIGGER')) })?.skipped).toHaveLength(2);
  });
  it('looks a dotted name up whole, then by its last segment only when the whole is unknown', () => {
    const withDotted = new Map([...components, ['ns.cartrigger', new Set(['Car__c', 'Dock__c'])]]);
    const whole = findSharedFailure({ ...base, components: withDotted, failures: fail(trig('ns.CarTrigger')) });
    expect(whole?.skipped.map(s => s.object)).toEqual(['Dock__c']);
    const last = findSharedFailure({ ...base, failures: fail(trig('ns.CarTrigger')) });
    expect(last?.skipped.map(s => s.object)).toEqual(['Boat__c', 'Lot__c']);
  });
  it('resolves every class frame and every segment of a dotted frame', () => {
    const message = `${trig('CarTrigger')}\nClass.Outer.Inner.run: line 3, column 1\nClass.Missing.go: line 4, column 1`;
    const out = findSharedFailure({
      ...base,
      components: new Map([...components].filter(([k]) => k !== 'cartrigger')),
      failures: fail(message)
    });
    expect(out?.components).toEqual([
      { kind: 'class', name: 'Outer' },
      { kind: 'class', name: 'Inner' }
    ]);
    expect(out?.skipped).toEqual([
      { object: 'Dock__c', reason: 'shared-failure with class Outer' },
      { object: 'Pier__c', reason: 'shared-failure with class Inner' }
    ]);
  });
  it('resolves a flow label through the label index', () => {
    const out = findSharedFailure({
      ...base,
      failures: fail('We can\'t save this record because the "Car  After SAVE" process failed.', FLOW)
    });
    expect(out?.components).toEqual([{ kind: 'flow', name: 'car_after_save' }]);
    expect(out?.skipped).toEqual([{ object: 'Boat__c', reason: 'shared-failure with flow car_after_save' }]);
  });
  it('does nothing for an unknown flow label', () => {
    expect(findSharedFailure({ ...base, failures: fail('because the "Nope" process failed', FLOW) })).toBeUndefined();
  });
  describe('fallback when the error text names nothing (not English or unknown format)', () => {
    const german =
      'Wir können diesen Datensatz nicht speichern, weil der Prozess „Car After Save“ fehlgeschlagen ist. Geben Sie diese Details Ihrem Salesforce-Administrator.';
    const germanTrigger = 'CarTrigger: Ausführung von BeforeInsert verursacht durch: x';
    const kinds = new Map<string, 'trigger' | 'flow'>([
      ['cartrigger', 'trigger'],
      ['car_after_save', 'flow'],
      ['solo', 'trigger'],
      ['outer', 'trigger']
    ]);
    const withKinds = { ...base, componentKinds: kinds };

    it('parses no names from a German message', () => {
      expect(parseFailingRefs(german, FLOW)).toEqual([]);
      expect(parseFailingRefs(germanTrigger, TRIG)).toEqual([]);
    });
    it('skips pending objects that share a flow with the failed object (flow status)', () => {
      const out = findSharedFailure({ ...withKinds, failures: fail(german, FLOW) });
      expect(out?.skipped).toEqual([
        { object: 'Boat__c', reason: 'shared-failure with flow car_after_save (assumed: error text not recognized)' }
      ]);
      expect(out?.components).toEqual([{ kind: 'flow', name: 'car_after_save' }]);
    });
    it('skips pending objects that share a trigger with the failed object (trigger status)', () => {
      const out = findSharedFailure({ ...withKinds, failures: fail(germanTrigger, TRIG) });
      expect(out?.skipped.map(s => s.object)).toEqual(['Boat__c', 'Lot__c', 'Dock__c']);
      expect(out?.skipped.every(s => s.reason.includes('(assumed'))).toBe(true);
    });
    it('uses only the kind the status code names and never skips the failed object', () => {
      const out = findSharedFailure({ ...withKinds, failures: fail(germanTrigger, TRIG) });
      expect(out?.skipped.some(s => s.reason.includes('flow'))).toBe(false);
      expect(out?.skipped.map(s => s.object)).not.toContain('Car__c');
    });
    it('skips nothing when the scan has no kinds, or the failed object shares nothing', () => {
      expect(findSharedFailure({ ...base, failures: fail(german, FLOW) })).toBeUndefined();
      expect(findSharedFailure({ ...withKinds, object: 'Other__c', failures: fail(german, FLOW) })).toBeUndefined();
    });
    it('does not apply to other status codes or to transient failures', () => {
      expect(
        findSharedFailure({ ...withKinds, failures: fail(german, 'FIELD_CUSTOM_VALIDATION_EXCEPTION') })
      ).toBeUndefined();
      expect(findSharedFailure({ ...withKinds, failures: fail(german, 'UNABLE_TO_LOCK_ROW') })).toBeUndefined();
    });
    it('is not used when a name was read but is not in the project', () => {
      expect(findSharedFailure({ ...withKinds, failures: fail(trig('Mystery')) })).toBeUndefined();
    });
  });
  it('never skips objects that are not pending (already inserted) or the failed object', () => {
    expect(findSharedFailure({ ...base, pending: ['Other__c'], failures: fail(trig('CarTrigger')) })).toBeUndefined();
  });
  it('does nothing for transient or non-shared status codes', () => {
    expect(findSharedFailure({ ...base, failures: fail(trig('CarTrigger'), 'UNABLE_TO_LOCK_ROW') })).toBeUndefined();
    expect(
      findSharedFailure({ ...base, failures: fail(trig('CarTrigger'), 'FIELD_CUSTOM_VALIDATION_EXCEPTION') })
    ).toBeUndefined();
    expect(
      findSharedFailure({ ...base, failures: [{ index: 0, op: 'insert' as const, message: trig('CarTrigger') }] })
    ).toBeUndefined();
  });
  it('does nothing when the component is unparseable, unknown to the scan, or runs on nothing else', () => {
    expect(findSharedFailure({ ...base, failures: fail('REQUIRED_FIELD_MISSING') })).toBeUndefined();
    expect(findSharedFailure({ ...base, failures: fail(trig('Mystery')) })).toBeUndefined();
    expect(findSharedFailure({ ...base, failures: fail(trig('Solo')) })).toBeUndefined();
  });
  it('uses the first failure that yields a result', () => {
    const failures = [...fail('bad'), ...fail(trig('CarTrigger'))];
    expect(findSharedFailure({ ...base, failures })?.components).toEqual([{ kind: 'trigger', name: 'CarTrigger' }]);
  });
});
