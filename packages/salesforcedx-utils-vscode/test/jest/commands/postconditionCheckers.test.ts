/*
 * Copyright (c) 2024, salesforce.com, inc.
 * All rights reserved.
 * Licensed under the BSD 3-Clause license.
 * For full license text, see LICENSE.txt file in the repo root or https://opensource.org/licenses/BSD-3-Clause
 */

import { EmptyPostChecker } from '../../../src/commands/postconditionCheckers';
import { ContinueResponse, CancelResponse } from '../../../src/types';

describe('EmptyPostChecker', () => {
  let checker: EmptyPostChecker;

  beforeEach(() => {
    checker = new EmptyPostChecker();
  });

  it('should return CONTINUE response unchanged', async () => {
    const input: ContinueResponse<{ data: string }> = {
      type: 'CONTINUE',
      data: { data: 'test' }
    };

    const result = await checker.check(input);

    expect(result).toEqual(input);
    expect(result.type).toBe('CONTINUE');
  });

  it('should return CANCEL response unchanged', async () => {
    const input: CancelResponse = {
      type: 'CANCEL'
    };

    const result = await checker.check(input);

    expect(result).toEqual(input);
    expect(result.type).toBe('CANCEL');
  });

  it('should return CANCEL with message unchanged', async () => {
    const input: CancelResponse = {
      type: 'CANCEL',
      msg: 'Operation cancelled by user'
    };

    const result = await checker.check(input);

    expect(result).toEqual(input);
    expect(result.type).toBe('CANCEL');
    expect((result as CancelResponse).msg).toBe('Operation cancelled by user');
  });

  it('should handle complex data structures', async () => {
    const input: ContinueResponse<any> = {
      type: 'CONTINUE',
      data: {
        nested: {
          array: [1, 2, 3],
          object: { key: 'value' }
        }
      }
    };

    const result = await checker.check(input);

    expect(result).toEqual(input);
  });
});

