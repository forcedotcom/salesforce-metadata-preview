import { OrgUtils, Record } from '../../src/utils/orgUtils';
import { Org } from '@salesforce/core';
import { UIService } from '../../src/ui/UIService';

describe('orgUtils', () => {
  describe('Record type', () => {
    it('should allow creating a record with Id', () => {
      const record: Record = {
        Id: '001xx000003DGb2AAG',
        Name: 'Test Account'
      };

      expect(record.Id).toBe('001xx000003DGb2AAG');
      expect(record.Name).toBe('Test Account');
    });

    it('should allow creating a record without Id', () => {
      const record: Record = {
        Name: 'Test Account',
        Type: 'Customer'
      };

      expect(record.Id).toBeUndefined();
      expect(record.Name).toBe('Test Account');
    });

    it('should allow creating a record with attributes', () => {
      const record: Record = {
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
      const record: Record = {
        Id: '001xx000003DGb2AAG',
        Name: 'Test Account',
        CustomField__c: 'Custom Value'
      };

      expect(record['Id']).toBe('001xx000003DGb2AAG');
      expect(record['CustomField__c']).toBe('Custom Value');
    });

    it('should support nested objects in fields', () => {
      const record: Record = {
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
      const record: Record = {
        Id: '001xx000003DGb2AAG',
        Name: 'Test Account',
        Tags: ['tag1', 'tag2', 'tag3']
      };

      expect(Array.isArray(record.Tags)).toBe(true);
      expect(record.Tags).toHaveLength(3);
    });

    it('should support attributes with additional properties', () => {
      const record: Record = {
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

  describe('OrgUtils interface', () => {
    let mockOrg: Org;
    let mockUIService: UIService;
    let orgUtils: OrgUtils;

    beforeEach(() => {
      mockOrg = {
        getConnection: jest.fn()
      } as any;

      mockUIService = {
        showError: jest.fn(),
        showWarning: jest.fn(),
        showInfo: jest.fn(),
        withProgress: jest.fn()
      };

      orgUtils = {
        org: mockOrg,
        uiService: mockUIService,
        querySingleRecord: jest.fn(),
        openOrgUI: jest.fn()
      };
    });

    describe('org property', () => {
      it('should provide access to Org instance', () => {
        expect(orgUtils.org).toBe(mockOrg);
        expect(orgUtils.org).toBeDefined();
      });

      it('should be readonly', () => {
        expect(orgUtils.org).toBe(mockOrg);
        // TypeScript enforces readonly at compile time
        // orgUtils.org = {} as Org; // This would be a compile error
      });
    });

    describe('uiService property', () => {
      it('should provide access to UIService instance', () => {
        expect(orgUtils.uiService).toBe(mockUIService);
        expect(orgUtils.uiService).toBeDefined();
      });

      it('should be readonly', () => {
        expect(orgUtils.uiService).toBe(mockUIService);
        // TypeScript enforces readonly at compile time
        // orgUtils.uiService = {} as UIService; // This would be a compile error
      });
    });

    describe('querySingleRecord', () => {
      it('should query with SOQL string', async () => {
        const mockRecord = { Id: '001xx000003DGb2AAG', Name: 'Test' };
        orgUtils.querySingleRecord = jest.fn().mockResolvedValue(mockRecord);

        const result = await orgUtils.querySingleRecord('SELECT Id, Name FROM Account LIMIT 1', { tooling: false });

        expect(orgUtils.querySingleRecord).toHaveBeenCalledWith('SELECT Id, Name FROM Account LIMIT 1', {
          tooling: false
        });
        expect(result).toEqual(mockRecord);
      });

      it('should support tooling API option', async () => {
        const mockRecord = { Id: '01Ixx000000001AEAQ', DurableId: 'Account' };
        orgUtils.querySingleRecord = jest.fn().mockResolvedValue(mockRecord);

        const result = await orgUtils.querySingleRecord(
          "SELECT Id, DurableId FROM EntityDefinition WHERE QualifiedApiName = 'Account'",
          { tooling: true }
        );

        expect(orgUtils.querySingleRecord).toHaveBeenCalledWith(expect.any(String), { tooling: true });
        expect(result).toEqual(mockRecord);
      });

      it('should return typed record', async () => {
        interface CustomRecord extends Record {
          Id: string;
          Name: string;
          CustomField__c: string;
        }

        const mockRecord: CustomRecord = {
          Id: '001xx000003DGb2AAG',
          Name: 'Test',
          CustomField__c: 'Custom Value'
        };

        orgUtils.querySingleRecord = jest.fn().mockResolvedValue(mockRecord);

        const result = await orgUtils.querySingleRecord<CustomRecord>(
          'SELECT Id, Name, CustomField__c FROM CustomObject__c LIMIT 1',
          { tooling: false }
        );

        expect(result.Id).toBe('001xx000003DGb2AAG');
        expect(result.CustomField__c).toBe('Custom Value');
      });

      it('should handle query errors', async () => {
        orgUtils.querySingleRecord = jest.fn().mockRejectedValue(new Error('Query failed'));

        await expect(orgUtils.querySingleRecord('SELECT Id FROM Account', { tooling: false })).rejects.toThrow(
          'Query failed'
        );
      });

      it('should support queries with special characters', async () => {
        const mockRecord = { Id: '001xx000003DGb2AAG' };
        orgUtils.querySingleRecord = jest.fn().mockResolvedValue(mockRecord);

        await orgUtils.querySingleRecord("SELECT Id FROM Account WHERE Name = 'Test\\'s Account'", { tooling: false });

        expect(orgUtils.querySingleRecord).toHaveBeenCalledWith(expect.stringContaining("Test\\'s Account"), {
          tooling: false
        });
      });
    });

    describe('openOrgUI', () => {
      it('should open org UI without redirect URI', async () => {
        orgUtils.openOrgUI = jest.fn().mockResolvedValue(undefined);

        await orgUtils.openOrgUI();

        expect(orgUtils.openOrgUI).toHaveBeenCalledWith();
        expect(orgUtils.openOrgUI).toHaveBeenCalledTimes(1);
      });

      it('should open org UI with redirect URI', async () => {
        orgUtils.openOrgUI = jest.fn().mockResolvedValue(undefined);

        await orgUtils.openOrgUI('/lightning/setup/ObjectManager/home');

        expect(orgUtils.openOrgUI).toHaveBeenCalledWith('/lightning/setup/ObjectManager/home');
      });

      it('should handle errors when opening org UI', async () => {
        orgUtils.openOrgUI = jest.fn().mockRejectedValue(new Error('Failed to open org'));

        await expect(orgUtils.openOrgUI('/lightning/setup/Home/home')).rejects.toThrow('Failed to open org');
      });

      it('should support various redirect URI formats', async () => {
        orgUtils.openOrgUI = jest.fn().mockResolvedValue(undefined);

        await orgUtils.openOrgUI('/lightning/setup/ObjectManager/Account/Details/view');
        await orgUtils.openOrgUI('/setup/ui/recordtypeselect.jsp?ent=Account');
        await orgUtils.openOrgUI('/one/one.app#/sObject/Account/view');

        expect(orgUtils.openOrgUI).toHaveBeenCalledTimes(3);
      });

      it('should handle encoded URIs', async () => {
        orgUtils.openOrgUI = jest.fn().mockResolvedValue(undefined);

        const encodedUri = '/lightning/setup/PermSets/page?address=%2F0PS000000000001%3Fs%3DPermissionSetDetail';
        await orgUtils.openOrgUI(encodedUri);

        expect(orgUtils.openOrgUI).toHaveBeenCalledWith(encodedUri);
      });
    });
  });

  describe('real-world implementation examples', () => {
    let mockOrg: Org;
    let mockUIService: UIService;

    beforeEach(() => {
      mockOrg = {
        getConnection: jest.fn().mockReturnValue({
          query: jest.fn(),
          tooling: {
            query: jest.fn()
          },
          getApiVersion: jest.fn().mockReturnValue('59.0')
        }),
        getUsername: jest.fn().mockReturnValue('test@example.com')
      } as any;

      mockUIService = {
        showError: jest.fn(),
        showWarning: jest.fn(),
        showInfo: jest.fn(),
        withProgress: jest.fn(async (_title, task) => await task())
      };
    });

    it('should implement querySingleRecord with standard API', async () => {
      const mockConnection = mockOrg.getConnection();
      (mockConnection.query as jest.Mock).mockResolvedValue({
        records: [{ Id: '001xx000003DGb2AAG', Name: 'Test Account' }],
        totalSize: 1
      });

      const orgUtils: OrgUtils = {
        org: mockOrg,
        uiService: mockUIService,
        querySingleRecord: async <T extends Record>(query: string, options: { tooling?: boolean }): Promise<T> => {
          const connection = mockOrg.getConnection();
          const result = options.tooling ? await connection.tooling.query(query) : await connection.query(query);

          if (result.totalSize === 0) {
            throw new Error('No records found');
          }

          return result.records[0] as T;
        },
        openOrgUI: jest.fn()
      };

      const result = await orgUtils.querySingleRecord('SELECT Id, Name FROM Account LIMIT 1', { tooling: false });

      expect(result.Id).toBe('001xx000003DGb2AAG');
      expect(result.Name).toBe('Test Account');
    });

    it('should implement querySingleRecord with tooling API', async () => {
      const mockConnection = mockOrg.getConnection();
      (mockConnection.tooling.query as jest.Mock).mockResolvedValue({
        records: [{ Id: '01Ixx000000001AEAQ', DurableId: 'Account' }],
        totalSize: 1
      });

      const orgUtils: OrgUtils = {
        org: mockOrg,
        uiService: mockUIService,
        querySingleRecord: async <T extends Record>(query: string, options: { tooling?: boolean }): Promise<T> => {
          const connection = mockOrg.getConnection();
          const result = options.tooling ? await connection.tooling.query(query) : await connection.query(query);

          if (result.totalSize === 0) {
            throw new Error('No records found');
          }

          return result.records[0] as T;
        },
        openOrgUI: jest.fn()
      };

      const result = await orgUtils.querySingleRecord(
        "SELECT Id, DurableId FROM EntityDefinition WHERE QualifiedApiName = 'Account'",
        { tooling: true }
      );

      expect(result.Id).toBe('01Ixx000000001AEAQ');
      expect(result.DurableId).toBe('Account');
    });

    it('should handle query returning no records', async () => {
      const mockConnection = mockOrg.getConnection();
      (mockConnection.query as jest.Mock).mockResolvedValue({
        records: [],
        totalSize: 0
      });

      const orgUtils: OrgUtils = {
        org: mockOrg,
        uiService: mockUIService,
        querySingleRecord: async <T extends Record>(query: string, options: { tooling?: boolean }): Promise<T> => {
          const connection = mockOrg.getConnection();
          const result = options.tooling ? await connection.tooling.query(query) : await connection.query(query);

          if (result.totalSize === 0) {
            throw new Error('No records found');
          }

          return result.records[0] as T;
        },
        openOrgUI: jest.fn()
      };

      await expect(orgUtils.querySingleRecord('SELECT Id FROM NonExistent__c', { tooling: false })).rejects.toThrow(
        'No records found'
      );
    });

    it('should use uiService to show progress during query', async () => {
      const mockConnection = mockOrg.getConnection();
      (mockConnection.query as jest.Mock).mockResolvedValue({
        records: [{ Id: '001xx000003DGb2AAG' }],
        totalSize: 1
      });

      const orgUtils: OrgUtils = {
        org: mockOrg,
        uiService: mockUIService,
        querySingleRecord: async <T extends Record>(query: string, options: { tooling?: boolean }): Promise<T> => {
          return await mockUIService.withProgress('Querying Salesforce...', async () => {
            const connection = mockOrg.getConnection();
            const result = options.tooling ? await connection.tooling.query(query) : await connection.query(query);

            return result.records[0] as T;
          });
        },
        openOrgUI: jest.fn()
      };

      await orgUtils.querySingleRecord('SELECT Id FROM Account LIMIT 1', { tooling: false });

      expect(mockUIService.withProgress).toHaveBeenCalledWith('Querying Salesforce...', expect.any(Function));
    });

    it('should use uiService to show errors', async () => {
      const orgUtils: OrgUtils = {
        org: mockOrg,
        uiService: mockUIService,
        querySingleRecord: async <T extends Record>(query: string, options: { tooling?: boolean }): Promise<T> => {
          try {
            const connection = mockOrg.getConnection();
            const result = options.tooling ? await connection.tooling.query(query) : await connection.query(query);

            return result.records[0] as T;
          } catch (error) {
            mockUIService.showError('Failed to query Salesforce');
            throw error;
          }
        },
        openOrgUI: jest.fn()
      };

      const mockConnection = mockOrg.getConnection();
      (mockConnection.query as jest.Mock).mockRejectedValue(new Error('Query failed'));

      await expect(orgUtils.querySingleRecord('SELECT Id FROM Account', { tooling: false })).rejects.toThrow(
        'Query failed'
      );

      expect(mockUIService.showError).toHaveBeenCalledWith('Failed to query Salesforce');
    });
  });

  describe('type safety', () => {
    it('should enforce type constraints on generic querySingleRecord', async () => {
      interface AccountRecord extends Record {
        Id: string;
        Name: string;
        Industry?: string;
      }

      const orgUtils: OrgUtils = {
        org: {} as Org,
        uiService: {} as UIService,
        querySingleRecord: async <T extends Record>(_query: string, _options: { tooling?: boolean }): Promise<T> => {
          return {
            Id: '001xx000003DGb2AAG',
            Name: 'Test Account',
            Industry: 'Technology'
          } as unknown as T;
        },
        openOrgUI: jest.fn()
      };

      const result = await orgUtils.querySingleRecord<AccountRecord>('SELECT Id, Name, Industry FROM Account LIMIT 1', {
        tooling: false
      });

      // TypeScript ensures these properties exist
      expect(result.Id).toBeDefined();
      expect(result.Name).toBeDefined();
      expect(result.Industry).toBeDefined();
    });
  });
});
