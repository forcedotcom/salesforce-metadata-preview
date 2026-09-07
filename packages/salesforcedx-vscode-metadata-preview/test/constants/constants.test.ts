import { CONFIG_SECTION, DEFAULT_PROJECT_SOURCE, FIX_WITH_VIBES_SETTING } from '../../src/constants/constants';
import packageJson from '../../package.json';

describe('constants', () => {
  it('defines the default Salesforce project source path', () => {
    expect(DEFAULT_PROJECT_SOURCE).toBe('force-app/main/default');
  });

  describe('Fix with Vibes setting wiring', () => {
    // The runtime reads getConfiguration(CONFIG_SECTION).get(FIX_WITH_VIBES_SETTING),
    // so the fully-qualified key is CONFIG_SECTION + '.' + FIX_WITH_VIBES_SETTING.
    // That MUST match the property key declared in package.json's
    // contributes.configuration, or the read silently resolves to a non-existent
    // key and the setting is stuck at its default forever. Pin both halves and
    // the composition against the manifest so a rename of one without the other
    // fails here rather than shipping a dead toggle.
    const fullKey = `${CONFIG_SECTION}.${FIX_WITH_VIBES_SETTING}`;

    it('composes to the package.json configuration property key', () => {
      expect(fullKey).toBe('salesforce.metadataPreview.enableFixWithVibes');
      const properties = packageJson.contributes.configuration.properties as Record<string, unknown>;
      // Pass the key as a single-element array so Jest treats it literally; a
      // dotted string is split into a nested path (properties.salesforce...),
      // which would never match this flat, dot-containing manifest key.
      expect(properties).toHaveProperty([fullKey]);
    });

    it('declares the setting as a boolean defaulting to false in the manifest', () => {
      const property = (
        packageJson.contributes.configuration.properties as Record<string, { type: string; default: unknown }>
      )[fullKey];
      expect(property.type).toBe('boolean');
      expect(property.default).toBe(false);
    });
  });
});
