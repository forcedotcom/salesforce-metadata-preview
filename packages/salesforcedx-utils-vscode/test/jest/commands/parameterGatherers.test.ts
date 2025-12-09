/*
 * Copyright (c) 2024, salesforce.com, inc.
 * All rights reserved.
 * Licensed under the BSD 3-Clause license.
 * For full license text, see LICENSE.txt file in the repo root or https://opensource.org/licenses/BSD-3-Clause
 */

import { CompositeParametersGatherer, EmptyParametersGatherer } from '../../../src/commands/parameterGatherers';
import { ParametersGatherer, ContinueResponse } from '../../../src/types';

describe('EmptyParametersGatherer', () => {
  it('should return CONTINUE with empty data', async () => {
    const gatherer = new EmptyParametersGatherer();
    const result = await gatherer.gather();

    expect(result.type).toBe('CONTINUE');
    expect((result as ContinueResponse<{}>).data).toEqual({});
  });
});

describe('CompositeParametersGatherer', () => {
  it('should aggregate data from multiple gatherers', async () => {
    const gatherer1: ParametersGatherer<{ name: string }> = {
      gather: jest.fn().mockResolvedValue({
        type: 'CONTINUE',
        data: { name: 'John' }
      })
    };

    const gatherer2: ParametersGatherer<{ age: number }> = {
      gather: jest.fn().mockResolvedValue({
        type: 'CONTINUE',
        data: { age: 30 }
      })
    };

    const composite = new CompositeParametersGatherer(gatherer1, gatherer2);
    const result = await composite.gather();

    expect(result.type).toBe('CONTINUE');
    expect((result as ContinueResponse<any>).data).toEqual({
      name: 'John',
      age: 30
    });
  });

  it('should return CANCEL if any gatherer cancels', async () => {
    const gatherer1: ParametersGatherer<{ name: string }> = {
      gather: jest.fn().mockResolvedValue({
        type: 'CONTINUE',
        data: { name: 'John' }
      })
    };

    const gatherer2: ParametersGatherer<{ age: number }> = {
      gather: jest.fn().mockResolvedValue({
        type: 'CANCEL'
      })
    };

    const composite = new CompositeParametersGatherer(gatherer1, gatherer2);
    const result = await composite.gather();

    expect(result.type).toBe('CANCEL');
  });

  it('should handle single gatherer', async () => {
    const gatherer: ParametersGatherer<{ value: string }> = {
      gather: jest.fn().mockResolvedValue({
        type: 'CONTINUE',
        data: { value: 'test' }
      })
    };

    const composite = new CompositeParametersGatherer(gatherer);
    const result = await composite.gather();

    expect(result.type).toBe('CONTINUE');
    expect((result as ContinueResponse<any>).data).toEqual({ value: 'test' });
  });

  it('should stop processing on first CANCEL', async () => {
    const gatherer1: ParametersGatherer<any> = {
      gather: jest.fn().mockResolvedValue({
        type: 'CONTINUE',
        data: { first: true }
      })
    };

    const gatherer2: ParametersGatherer<any> = {
      gather: jest.fn().mockResolvedValue({
        type: 'CANCEL'
      })
    };

    const gatherer3: ParametersGatherer<any> = {
      gather: jest.fn().mockResolvedValue({
        type: 'CONTINUE',
        data: { third: true }
      })
    };

    const composite = new CompositeParametersGatherer(gatherer1, gatherer2, gatherer3);
    const result = await composite.gather();

    expect(result.type).toBe('CANCEL');
    expect(gatherer1.gather).toHaveBeenCalled();
    expect(gatherer2.gather).toHaveBeenCalled();
    expect(gatherer3.gather).not.toHaveBeenCalled();
  });

  it('should merge overlapping keys (later gatherer overwrites)', async () => {
    const gatherer1: ParametersGatherer<{ key: string }> = {
      gather: jest.fn().mockResolvedValue({
        type: 'CONTINUE',
        data: { key: 'value1' }
      })
    };

    const gatherer2: ParametersGatherer<{ key: string }> = {
      gather: jest.fn().mockResolvedValue({
        type: 'CONTINUE',
        data: { key: 'value2' }
      })
    };

    const composite = new CompositeParametersGatherer(gatherer1, gatherer2);
    const result = await composite.gather();

    expect(result.type).toBe('CONTINUE');
    expect((result as ContinueResponse<any>).data.key).toBe('value2');
  });
});
