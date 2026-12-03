/**
 * What a host can set for data seeding in `PreviewEngine.preview`. A host can only
 * turn seeding off and cap the object count; the step's timeout and retries are not
 * host-settable.
 */
export interface SeedDataOptions {
  /**
   * Set to `false` to turn seeding off for this run. Default true. Checked in
   * the step's `shouldExecute`, so the step is skipped and the preview carries on.
   */
  enabled?: boolean;

  /**
   * Cap on objects described and seeded: a whole number, default 200 (anything else
   * falls back to the default; 0 or less seeds nothing). Required parents of a
   * seeded object are pulled in. They are exempt from this cap and count toward
   * the describe budget (3 x this value). That pull is the only
   * org fetch for objects the project does not reference, and it is minimal:
   * describe only, required lookups only (never optional ones), never setup
   * objects (User, Group, ...), and parents of parents only while they stay
   * required.
   */
  maxObjects?: number;
}
