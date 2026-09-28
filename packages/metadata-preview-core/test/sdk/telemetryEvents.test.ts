import { bucketComponentScale, CoreTelemetryEvent } from '../../src/sdk/telemetryEvents';

describe('CoreTelemetryEvent', () => {
  it('exposes the stable core-emitted event names', () => {
    expect(CoreTelemetryEvent.SetupStep).toBe('preview.setupStep');
    expect(CoreTelemetryEvent.DeployScale).toBe('preview.deployScale');
  });
});

describe('bucketComponentScale', () => {
  it.each([
    [1, '1-10'],
    [10, '1-10'],
    [11, '11-50'],
    [50, '11-50'],
    [51, '51-200'],
    [200, '51-200'],
    [201, '201-500'],
    [500, '201-500'],
    [501, '500+'],
    [100000, '500+']
  ])('buckets a positive total %s as %s', (total, expected) => {
    expect(bucketComponentScale(total)).toBe(expected);
  });

  // The guard lives INSIDE the function (not just at the call site) so this
  // public SDK export can never emit a misleading bucket for a non-positive or
  // non-finite input.
  it.each([0, -1, -500, NaN, Infinity, -Infinity])(
    'returns undefined for the non-positive/non-finite input %s',
    total => {
      expect(bucketComponentScale(total)).toBeUndefined();
    }
  );
});
