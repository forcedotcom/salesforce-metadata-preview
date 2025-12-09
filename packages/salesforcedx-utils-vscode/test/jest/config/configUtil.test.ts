/*
 * Copyright (c) 2025, salesforce.com, inc.
 * All rights reserved.
 * Licensed under the BSD 3-Clause license.
 * For full license text, see LICENSE.txt file in the repo root or https://opensource.org/licenses/BSD-3-Clause
 */
import { Config, ConfigAggregator, Org, OrgConfigProperties, StateAggregator } from '@salesforce/core';
import { workspaceUtils } from '../../../src';
import { ConfigUtil, ConfigSource } from '../../../src/config/configUtil';
import { ConfigAggregatorProvider } from '../../../src/providers';
import { TelemetryService } from '../../../src/services/telemetry';

jest.mock('../../../src/providers', () => ({
  ConfigAggregatorProvider: {
    getInstance: jest.fn()
  }
}));

jest.mock('../../../src/services/telemetry', () => ({
  TelemetryService: {
    getInstance: jest.fn(() => ({
      sendException: jest.fn()
    }))
  }
}));

jest.mock('../../../src', () => ({
  workspaceUtils: {
    getRootWorkspacePath: jest.fn()
  }
}));

jest.mock('@salesforce/core', () => ({
  Config: {
    create: jest.fn(),
    getDefaultOptions: jest.fn()
  },
  ConfigAggregator: {
    Location: {
      LOCAL: 'Local',
      GLOBAL: 'Global'
    }
  },
  OrgConfigProperties: {
    ORG_API_VERSION: 'org-api-version',
    ORG_CUSTOM_METADATA_TEMPLATES: 'org-custom-metadata-templates'
  },
  StateAggregator: {
    getInstance: jest.fn(),
    clearInstance: jest.fn()
  },
  Org: {
    create: jest.fn()
  }
}));

describe('ConfigUtil', () => {
  let mockConfigAggregator: any;
  let mockConfigAggregatorProvider: any;
  let mockStateAggregator: any;

  beforeEach(() => {
    mockConfigAggregator = {
      getLocation: jest.fn(),
      getPropertyValue: jest.fn()
    };

    mockConfigAggregatorProvider = {
      getConfigAggregator: jest.fn().mockResolvedValue(mockConfigAggregator),
      reloadConfigAggregators: jest.fn().mockResolvedValue(undefined)
    };

    (ConfigAggregatorProvider.getInstance as jest.Mock).mockReturnValue(mockConfigAggregatorProvider);

    mockStateAggregator = {
      aliases: {
        getAll: jest.fn(),
        getUsername: jest.fn()
      }
    };

    (StateAggregator.getInstance as jest.Mock).mockResolvedValue(mockStateAggregator);
    (workspaceUtils.getRootWorkspacePath as jest.Mock).mockReturnValue('/test/workspace');
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('getConfigSource', () => {
    it('should return Local for local config', async () => {
      mockConfigAggregator.getLocation.mockReturnValue(ConfigAggregator.Location.LOCAL);
      const result = await ConfigUtil.getConfigSource('test-key');
      expect(result).toBe(ConfigSource.Local);
    });

    it('should return Global for global config', async () => {
      mockConfigAggregator.getLocation.mockReturnValue(ConfigAggregator.Location.GLOBAL);
      const result = await ConfigUtil.getConfigSource('test-key');
      expect(result).toBe(ConfigSource.Global);
    });

    it('should return None for non-existent config', async () => {
      mockConfigAggregator.getLocation.mockReturnValue('Unknown');
      const result = await ConfigUtil.getConfigSource('test-key');
      expect(result).toBe(ConfigSource.None);
    });
  });

  describe('getUserConfiguredApiVersion', () => {
    it('should return API version when set', async () => {
      mockConfigAggregator.getPropertyValue.mockReturnValue('59.0');
      const result = await ConfigUtil.getUserConfiguredApiVersion();
      expect(result).toBe('59.0');
      expect(mockConfigAggregator.getPropertyValue).toHaveBeenCalledWith(OrgConfigProperties.ORG_API_VERSION);
    });

    it('should return undefined when not set', async () => {
      mockConfigAggregator.getPropertyValue.mockReturnValue(undefined);
      const result = await ConfigUtil.getUserConfiguredApiVersion();
      expect(result).toBeUndefined();
    });
  });

  describe('getTargetOrgOrAlias', () => {
    it('should return target org when set', async () => {
      mockConfigAggregator.getPropertyValue.mockReturnValue('myOrg');
      const result = await ConfigUtil.getTargetOrgOrAlias();
      expect(result).toBe('myOrg');
    });

    it('should return undefined when not set', async () => {
      mockConfigAggregator.getPropertyValue.mockReturnValue(undefined);
      const result = await ConfigUtil.getTargetOrgOrAlias();
      expect(result).toBeUndefined();
    });

    it('should handle errors and send telemetry', async () => {
      const error = new Error('Config error');
      mockConfigAggregatorProvider.getConfigAggregator.mockRejectedValue(error);
      const mockTelemetryService = { sendException: jest.fn() };
      (TelemetryService.getInstance as jest.Mock).mockReturnValue(mockTelemetryService);

      await expect(ConfigUtil.getTargetOrgOrAlias()).rejects.toThrow('Config error');
      expect(mockTelemetryService.sendException).toHaveBeenCalledWith('get_target_org_alias', 'Config error');
    });
  });

  describe('isGlobalTargetOrg', () => {
    it('should return true when target org is global', async () => {
      mockConfigAggregator.getLocation.mockReturnValue(ConfigAggregator.Location.GLOBAL);
      const result = await ConfigUtil.isGlobalTargetOrg();
      expect(result).toBe(true);
    });

    it('should return false when target org is local', async () => {
      mockConfigAggregator.getLocation.mockReturnValue(ConfigAggregator.Location.LOCAL);
      const result = await ConfigUtil.isGlobalTargetOrg();
      expect(result).toBe(false);
    });
  });

  describe('getTemplatesDirectory', () => {
    it('should return templates directory when set', async () => {
      mockConfigAggregator.getPropertyValue.mockReturnValue('/path/to/templates');
      const result = await ConfigUtil.getTemplatesDirectory();
      expect(result).toBe('/path/to/templates');
    });

    it('should return undefined when not set', async () => {
      mockConfigAggregator.getPropertyValue.mockReturnValue(undefined);
      const result = await ConfigUtil.getTemplatesDirectory();
      expect(result).toBeUndefined();
    });
  });

  describe('isTelemetryDisabled', () => {
    it('should return true when telemetry is disabled', async () => {
      mockConfigAggregator.getPropertyValue.mockReturnValue('true');
      const result = await ConfigUtil.isTelemetryDisabled();
      expect(result).toBe(true);
    });

    it('should return false when telemetry is enabled', async () => {
      mockConfigAggregator.getPropertyValue.mockReturnValue('false');
      const result = await ConfigUtil.isTelemetryDisabled();
      expect(result).toBe(false);
    });
  });

  describe('getTargetDevHubOrAlias', () => {
    it('should return dev hub when set', async () => {
      mockConfigAggregator.getPropertyValue.mockReturnValue('DevHub');
      const result = await ConfigUtil.getTargetDevHubOrAlias();
      expect(result).toBe('DevHub');
    });

    it('should return undefined when not set', async () => {
      mockConfigAggregator.getPropertyValue.mockReturnValue(undefined);
      const result = await ConfigUtil.getTargetDevHubOrAlias();
      expect(result).toBeUndefined();
    });
  });

  describe('getGlobalTargetDevHubOrAlias', () => {
    it('should return global dev hub when set', async () => {
      const mockConfig = {
        get: jest.fn().mockReturnValue('GlobalDevHub')
      };
      (Config.create as jest.Mock).mockResolvedValue(mockConfig);
      const result = await ConfigUtil.getGlobalTargetDevHubOrAlias();
      expect(result).toBe('GlobalDevHub');
      expect(Config.create).toHaveBeenCalledWith({ isGlobal: true });
    });

    it('should return undefined when not set', async () => {
      const mockConfig = {
        get: jest.fn().mockReturnValue(undefined)
      };
      (Config.create as jest.Mock).mockResolvedValue(mockConfig);
      const result = await ConfigUtil.getGlobalTargetDevHubOrAlias();
      expect(result).toBeUndefined();
    });
  });

  describe('getAllAliasesFor', () => {
    it('should return all aliases for username', async () => {
      mockStateAggregator.aliases.getAll.mockReturnValue(['alias1', 'alias2']);
      const result = await ConfigUtil.getAllAliasesFor('test@example.com');
      expect(result).toEqual(['alias1', 'alias2']);
      expect(StateAggregator.clearInstance).toHaveBeenCalled();
    });
  });

  describe('getUsername', () => {
    it('should return username when target org is set', async () => {
      mockConfigAggregator.getPropertyValue.mockReturnValue('myOrg');
      mockStateAggregator.aliases.getUsername.mockReturnValue('test@example.com');
      const result = await ConfigUtil.getUsername();
      expect(result).toBe('test@example.com');
    });

    it('should return undefined when target org is not set', async () => {
      mockConfigAggregator.getPropertyValue.mockReturnValue(undefined);
      const result = await ConfigUtil.getUsername();
      expect(result).toBeUndefined();
    });

    it('should return usernameOrAlias when getUsername returns null', async () => {
      mockConfigAggregator.getPropertyValue.mockReturnValue('myOrg');
      mockStateAggregator.aliases.getUsername.mockReturnValue(null);
      const result = await ConfigUtil.getUsername();
      expect(result).toBe('myOrg');
    });
  });

  describe('getDevHubUsername', () => {
    it('should return dev hub username when set', async () => {
      mockConfigAggregator.getPropertyValue.mockReturnValue('DevHub');
      mockStateAggregator.aliases.getUsername.mockReturnValue('devhub@example.com');
      const result = await ConfigUtil.getDevHubUsername();
      expect(result).toBe('devhub@example.com');
    });

    it('should return undefined when dev hub is not set', async () => {
      mockConfigAggregator.getPropertyValue.mockReturnValue(undefined);
      const result = await ConfigUtil.getDevHubUsername();
      expect(result).toBeUndefined();
    });
  });

  describe('getUsernameFor', () => {
    it('should return username for alias', async () => {
      mockStateAggregator.aliases.getUsername.mockReturnValue('test@example.com');
      const result = await ConfigUtil.getUsernameFor('myAlias');
      expect(result).toBe('test@example.com');
    });

    it('should return original value if no alias found', async () => {
      mockStateAggregator.aliases.getUsername.mockReturnValue(null);
      const result = await ConfigUtil.getUsernameFor('test@example.com');
      expect(result).toBe('test@example.com');
    });
  });

  describe('unsetTargetOrg', () => {
    let mockConfig: any;
    let chdirSpy: jest.SpyInstance;

    beforeEach(() => {
      chdirSpy = jest.spyOn(process, 'chdir').mockImplementation(() => {});
      mockConfig = {
        unset: jest.fn(),
        write: jest.fn().mockResolvedValue(undefined)
      };
      (Config.create as jest.Mock).mockResolvedValue(mockConfig);
      (workspaceUtils.getRootWorkspacePath as jest.Mock).mockReturnValue('/workspace');
      mockConfigAggregatorProvider.reloadConfigAggregators.mockResolvedValue(undefined);
    });

    afterEach(() => {
      chdirSpy.mockRestore();
    });

    it('should unset target org and reload config', async () => {
      await ConfigUtil.unsetTargetOrg();

      expect(Config.create).toHaveBeenCalled();
      expect(mockConfig.unset).toHaveBeenCalledWith('target-org');
      expect(mockConfig.write).toHaveBeenCalled();
      expect(mockConfigAggregatorProvider.reloadConfigAggregators).toHaveBeenCalled();
      expect(StateAggregator.clearInstance).toHaveBeenCalled();
    });
  });

  describe('setTargetOrgOrAlias', () => {
    let mockConfig: any;
    let chdirSpy: jest.SpyInstance;

    beforeEach(() => {
      chdirSpy = jest.spyOn(process, 'chdir').mockImplementation(() => {});
      mockConfig = {
        set: jest.fn(),
        write: jest.fn().mockResolvedValue(undefined)
      };
      (Config.create as jest.Mock).mockResolvedValue(mockConfig);
      (workspaceUtils.getRootWorkspacePath as jest.Mock).mockReturnValue('/workspace');
      mockConfigAggregatorProvider.reloadConfigAggregators.mockResolvedValue(undefined);
    });

    afterEach(() => {
      chdirSpy.mockRestore();
    });

    it('should set target org and reload config', async () => {
      const mockOrg = { getConnection: jest.fn() };
      (Org.create as jest.Mock).mockResolvedValue(mockOrg);

      await ConfigUtil.setTargetOrgOrAlias('test@example.com');

      expect(mockConfig.set).toHaveBeenCalledWith('target-org', 'test@example.com');
      expect(mockConfig.write).toHaveBeenCalled();
      expect(mockConfigAggregatorProvider.reloadConfigAggregators).toHaveBeenCalled();
      expect(StateAggregator.clearInstance).toHaveBeenCalled();
    });

    it('should handle empty username', async () => {
      await ConfigUtil.setTargetOrgOrAlias('');

      expect(mockConfig.set).toHaveBeenCalledWith('target-org', '');
      expect(mockConfig.write).toHaveBeenCalled();
    });
  });
});
