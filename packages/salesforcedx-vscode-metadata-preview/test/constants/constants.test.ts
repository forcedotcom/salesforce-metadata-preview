import {
  CONFIG_SECTION,
  DEFAULT_PROJECT_SOURCE,
  FIX_WITH_VIBES_SETTING,
  SEED_DATA_SETTING
} from '../../src/constants/constants';
import packageJson from '../../package.json';

describe('constants', () => {
  it('defines the default Salesforce project source path', () => {
    expect(DEFAULT_PROJECT_SOURCE).toBe('force-app/main/default');
  });

  describe('Fix with Vibes setting wiring', () => {
    // The runtime reads getConfiguration(CONFIG_SECTION).get(FIX_WITH_VIBES_SETTING, false),
    // so the fully-qualified key is CONFIG_SECTION + '.' + FIX_WITH_VIBES_SETTING. Pin the
    // composition so a rename of one half without the other is caught here.
    const fullKey = `${CONFIG_SECTION}.${FIX_WITH_VIBES_SETTING}`;

    it('composes to the expected fully-qualified setting key', () => {
      expect(fullKey).toBe('salesforce.metadataPreview.enableFixWithVibes');
    });

    it('is dark-launched: intentionally NOT declared in the manifest', () => {
      // "Fix with Vibes" is dark-launched. The setting is deliberately omitted
      // from contributes.configuration so it never appears in the Settings UI;
      // the code reads it with a `false` default, so it stays off unless an
      // internal user opts in by hand-editing settings.json. If the feature is
      // ever surfaced to users, re-declare the setting (boolean, default false)
      // and restore the manifest type/default assertions this test used to make.
      const contributes = packageJson.contributes as { configuration?: { properties: Record<string, unknown> } };
      expect(contributes.configuration?.properties).not.toHaveProperty(fullKey);
    });
  });

  describe('seed data setting wiring', () => {
    const fullKey = `${CONFIG_SECTION}.${SEED_DATA_SETTING}`;

    it('composes to the expected fully-qualified setting key', () => {
      expect(fullKey).toBe('salesforce.metadataPreview.seedDataEnabled');
    });

    it('is declared in the manifest as a boolean that defaults to true', () => {
      const contributes = packageJson.contributes as { configuration?: { properties: Record<string, unknown> } };
      expect(contributes.configuration?.properties[fullKey]).toMatchObject({ type: 'boolean', default: true });
    });
  });
});
