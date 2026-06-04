import { PluginOrgContext, SObjectRecord } from '../../src/sdk/orgContext';
import { IUIService } from '../../src/sdk/uiService';
import { createStubLogger } from '../helpers/loggerTestUtils';

describe('orgContext', () => {
  describe('SObjectRecord type', () => {
    it('should allow creating a record with Id', () => {
      const record: SObjectRecord = {
        Id: '001xx000003DGb2AAG',
        Name: 'Test Account'
      };

      expect(record.Id).toBe('001xx000003DGb2AAG');
      expect(record.Name).toBe('Test Account');
    });

    it('should allow creating a record without Id', () => {
      const record: SObjectRecord = {
        Name: 'Test Account',
        Type: 'Customer'
      };

      expect(record.Id).toBeUndefined();
      expect(record.Name).toBe('Test Account');
    });

    it('should allow creating a record with attributes', () => {
      const record: SObjectRecord = {
        Id: '001xx000003DGb2AAG',
        Name: 'Test Account',
        attributes: {
          type: 'Account',
          url: '/services/data/v59.0/sobjects/Account/001xx000003DGb2AAG'
        }
      };

      expect(record.attributes).toBeDefined();
      expect(record.attributes?.type).toBe('Account');
      expect(record.attributes?.url).toContain('/Account/');
    });

    it('should support dynamic field access', () => {
      const record: SObjectRecord = {
        Id: '001xx000003DGb2AAG',
        Name: 'Test Account',
        CustomField__c: 'Custom Value'
      };

      expect(record['Id']).toBe('001xx000003DGb2AAG');
      expect(record['CustomField__c']).toBe('Custom Value');
    });

    it('should support nested objects in fields', () => {
      const record: SObjectRecord = {
        Id: '001xx000003DGb2AAG',
        Name: 'Test Account',
        Owner: {
          Id: '005xx000000000001',
          Name: 'John Doe'
        }
      };

      expect(record.Owner).toBeDefined();
      expect(record.Owner.Id).toBe('005xx000000000001');
      expect(record.Owner.Name).toBe('John Doe');
    });

    it('should support array fields', () => {
      const record: SObjectRecord = {
        Id: '001xx000003DGb2AAG',
        Name: 'Test Account',
        Tags: ['tag1', 'tag2', 'tag3']
      };

      expect(Array.isArray(record.Tags)).toBe(true);
      expect(record.Tags).toHaveLength(3);
    });

    it('should support attributes with additional properties', () => {
      const record: SObjectRecord = {
        Id: '001xx000003DGb2AAG',
        attributes: {
          type: 'Account',
          url: '/services/data/v59.0/sobjects/Account/001xx000003DGb2AAG',
          referenceId: 'ref1',
          externalId: 'ext123'
        }
      };

      expect(record.attributes?.referenceId).toBe('ref1');
      expect(record.attributes?.externalId).toBe('ext123');
    });
  });

  describe('PluginOrgContext interface', () => {
    let mockUIService: IUIService;
    let pluginContext: PluginOrgContext;

    beforeEach(() => {
      mockUIService = {
        showError: jest.fn(),
        showWarning: jest.fn(),
        showInfo: jest.fn(),
        withProgress: jest.fn()
      };

      pluginContext = {
        querySingleRecord: jest.fn(),
        logger: createStubLogger()
      };
    });

    describe('querySingleRecord', () => {
      it('should query with SOQL string', async () => {
        const mockRecord = { Id: '001xx000003DGb2AAG', Name: 'Test' };
        pluginContext.querySingleRecord = jest.fn().mockResolvedValue(mockRecord);

        const result = await pluginContext.querySingleRecord('SELECT Id, Name FROM Account LIMIT 1', {
          tooling: false
        });

        expect(pluginContext.querySingleRecord).toHaveBeenCalledWith('SELECT Id, Name FROM Account LIMIT 1', {
          tooling: false
        });
        expect(result).toEqual(mockRecord);
      });

      it('should support tooling API option', async () => {
        const mockRecord = { Id: '01Ixx000000001AEAQ', DurableId: 'Account' };
        pluginContext.querySingleRecord = jest.fn().mockResolvedValue(mockRecord);

        const result = await pluginContext.querySingleRecord(
          "SELECT Id, DurableId FROM EntityDefinition WHERE QualifiedApiName = 'Account'",
          { tooling: true }
        );

        expect(pluginContext.querySingleRecord).toHaveBeenCalledWith(expect.any(String), { tooling: true });
        expect(result).toEqual(mockRecord);
      });

      it('should return typed record', async () => {
        interface CustomRecord extends SObjectRecord {
          Id: string;
          Name: string;
          CustomField__c: string;
        }

        const mockRecord: CustomRecord = {
          Id: '001xx000003DGb2AAG',
          Name: 'Test',
          CustomField__c: 'Custom Value'
        };

        pluginContext.querySingleRecord = jest.fn().mockResolvedValue(mockRecord);

        const result = await pluginContext.querySingleRecord<CustomRecord>(
          'SELECT Id, Name, CustomField__c FROM CustomObject__c LIMIT 1',
          { tooling: false }
        );

        expect(result?.Id).toBe('001xx000003DGb2AAG');
        expect(result?.CustomField__c).toBe('Custom Value');
      });

      it('should handle query errors', async () => {
        pluginContext.querySingleRecord = jest.fn().mockRejectedValue(new Error('Query failed'));

        await expect(pluginContext.querySingleRecord('SELECT Id FROM Account', { tooling: false })).rejects.toThrow(
          'Query failed'
        );
      });

      it('should support queries with special characters', async () => {
        const mockRecord = { Id: '001xx000003DGb2AAG' };
        pluginContext.querySingleRecord = jest.fn().mockResolvedValue(mockRecord);

        await pluginContext.querySingleRecord("SELECT Id FROM Account WHERE Name = 'Test\\'s Account'", {
          tooling: false
        });

        expect(pluginContext.querySingleRecord).toHaveBeenCalledWith(expect.stringContaining("Test\\'s Account"), {
          tooling: false
        });
      });
    });

    it('exposes the local mock UI service for symmetry with the legacy test', () => {
      // Reference mockUIService so the variable participates in lint tracking,
      // even though PluginOrgContext does not depend on IUIService directly.
      expect(mockUIService.showError).toBeDefined();
    });
  });

  describe('real-world implementation examples', () => {
    let mockUIService: IUIService;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let mockConnection: any;

    beforeEach(() => {
      mockConnection = {
        query: jest.fn(),
        tooling: {
          query: jest.fn()
        }
      };

      mockUIService = {
        showError: jest.fn(),
        showWarning: jest.fn(),
        showInfo: jest.fn(),
        withProgress: jest.fn(async (_title, task) => await task())
      };
    });

    it('should implement querySingleRecord with standard API', async () => {
      (mockConnection.query as jest.Mock).mockResolvedValue({
        records: [{ Id: '001xx000003DGb2AAG', Name: 'Test Account' }],
        totalSize: 1
      });

      const pluginContext: PluginOrgContext = {
        querySingleRecord: async <T extends SObjectRecord>(
          query: string,
          options: { tooling?: boolean }
        ): Promise<T | undefined> => {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const result: any = options.tooling
            ? await mockConnection.tooling.query(query)
            : await mockConnection.query(query);

          if (result.totalSize === 0) {
            throw new Error('No records found');
          }

          return result.records[0] as T;
        },
        logger: createStubLogger()
      };

      const result = await pluginContext.querySingleRecord('SELECT Id, Name FROM Account LIMIT 1', { tooling: false });

      expect(result?.Id).toBe('001xx000003DGb2AAG');
      expect(result?.Name).toBe('Test Account');
    });

    it('should implement querySingleRecord with tooling API', async () => {
      (mockConnection.tooling.query as jest.Mock).mockResolvedValue({
        records: [{ Id: '01Ixx000000001AEAQ', DurableId: 'Account' }],
        totalSize: 1
      });

      const pluginContext: PluginOrgContext = {
        querySingleRecord: async <T extends SObjectRecord>(
          query: string,
          options: { tooling?: boolean }
        ): Promise<T | undefined> => {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const result: any = options.tooling
            ? await mockConnection.tooling.query(query)
            : await mockConnection.query(query);

          if (result.totalSize === 0) {
            throw new Error('No records found');
          }

          return result.records[0] as T;
        },
        logger: createStubLogger()
      };

      const result = await pluginContext.querySingleRecord(
        "SELECT Id, DurableId FROM EntityDefinition WHERE QualifiedApiName = 'Account'",
        { tooling: true }
      );

      expect(result?.Id).toBe('01Ixx000000001AEAQ');
      expect(result?.DurableId).toBe('Account');
    });

    it('should handle query returning no records', async () => {
      (mockConnection.query as jest.Mock).mockResolvedValue({
        records: [],
        totalSize: 0
      });

      const pluginContext: PluginOrgContext = {
        querySingleRecord: async <T extends SObjectRecord>(
          query: string,
          options: { tooling?: boolean }
        ): Promise<T | undefined> => {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const result: any = options.tooling
            ? await mockConnection.tooling.query(query)
            : await mockConnection.query(query);

          if (result.totalSize === 0) {
            throw new Error('No records found');
          }

          return result.records[0] as T;
        },
        logger: createStubLogger()
      };

      await expect(
        pluginContext.querySingleRecord('SELECT Id FROM NonExistent__c', { tooling: false })
      ).rejects.toThrow('No records found');
    });

    it('should use uiService to show progress during query', async () => {
      (mockConnection.query as jest.Mock).mockResolvedValue({
        records: [{ Id: '001xx000003DGb2AAG' }],
        totalSize: 1
      });

      const pluginContext: PluginOrgContext = {
        querySingleRecord: async <T extends SObjectRecord>(
          query: string,
          options: { tooling?: boolean }
        ): Promise<T | undefined> => {
          return await mockUIService.withProgress('Querying Salesforce...', async () => {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const result: any = options.tooling
              ? await mockConnection.tooling.query(query)
              : await mockConnection.query(query);

            return result.records[0] as T;
          });
        },
        logger: createStubLogger()
      };

      await pluginContext.querySingleRecord('SELECT Id FROM Account LIMIT 1', { tooling: false });

      expect(mockUIService.withProgress).toHaveBeenCalledWith('Querying Salesforce...', expect.any(Function));
    });

    it('should use uiService to show errors', async () => {
      const pluginContext: PluginOrgContext = {
        querySingleRecord: async <T extends SObjectRecord>(
          query: string,
          options: { tooling?: boolean }
        ): Promise<T | undefined> => {
          try {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const result: any = options.tooling
              ? await mockConnection.tooling.query(query)
              : await mockConnection.query(query);

            return result.records[0] as T;
          } catch (error) {
            mockUIService.showError('Failed to query Salesforce');
            throw error;
          }
        },
        logger: createStubLogger()
      };

      (mockConnection.query as jest.Mock).mockRejectedValue(new Error('Query failed'));

      await expect(pluginContext.querySingleRecord('SELECT Id FROM Account', { tooling: false })).rejects.toThrow(
        'Query failed'
      );

      expect(mockUIService.showError).toHaveBeenCalledWith('Failed to query Salesforce');
    });
  });

  describe('type safety', () => {
    it('should enforce type constraints on generic querySingleRecord', async () => {
      interface AccountRecord extends SObjectRecord {
        Id: string;
        Name: string;
        Industry?: string;
      }

      const pluginContext: PluginOrgContext = {
        querySingleRecord: async <T extends SObjectRecord>(
          _query: string,
          _options: { tooling?: boolean }
        ): Promise<T | undefined> => {
          return {
            Id: '001xx000003DGb2AAG',
            Name: 'Test Account',
            Industry: 'Technology'
          } as unknown as T;
        },
        logger: createStubLogger()
      };

      const result = await pluginContext.querySingleRecord<AccountRecord>(
        'SELECT Id, Name, Industry FROM Account LIMIT 1',
        {
          tooling: false
        }
      );

      // TypeScript ensures these properties exist
      expect(result?.Id).toBeDefined();
      expect(result?.Name).toBeDefined();
      expect(result?.Industry).toBeDefined();
    });
  });
});
