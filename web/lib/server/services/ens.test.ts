import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import { OWNER_ROLES, labelId, recordCalls, registerPlan } from './ens';

const name = 'operator.agent.mistcash.eth';
const operator = '0x02E3759662E8465788db9b7b6A36CE4F42A508aB';
// Expected calldata from `cast calldata` against the PermissionedResolver setters.
const setAddress =
  '0xb4436dde0000000000000000000000000000000000000000000000000000000000000060000000000000000000000000000000000000000000000000000000000000003c00000000000000000000000000000000000000000000000000000000000000a0000000000000000000000000000000000000000000000000000000000000001d086f70657261746f72056167656e74086d697374636173680365746800000000000000000000000000000000000000000000000000000000000000000000001402e3759662e8465788db9b7b6a36ce4f42a508ab000000000000000000000000';
const setText =
  '0xc7279f88000000000000000000000000000000000000000000000000000000000000006000000000000000000000000000000000000000000000000000000000000000a000000000000000000000000000000000000000000000000000000000000000e0000000000000000000000000000000000000000000000000000000000000001d086f70657261746f72056167656e74086d697374636173680365746800000000000000000000000000000000000000000000000000000000000000000000000c6d6973742e72656365697665000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000077b2276223a317d00000000000000000000000000000000000000000000000000';

describe('recordCalls', () => {
  it('sets the ETH address, then each text, on the DNS-encoded name', () => {
    expect(recordCalls(name, operator, { 'mist.receive': '{"v":1}' }).map((c) => c.toLowerCase())).toEqual([setAddress, setText]);
  });

  it('writes no address record for a name without one', () => {
    expect(recordCalls(name, null, { 'mist.receive': '{"v":1}' })).toEqual([setText]);
  });
});

describe('registry ids and roles', () => {
  it('ids a label by its keccak256, as LibLabel.id does', () => {
    expect(labelId('operator')).toBe(0x46a52cf33029de9f84853745a87af28464c80bf0346df1b32e205fc73319f622n);
  });

  it("grants an owner the ETHRegistrar's roles: subregistry, resolver and transfer, with their admins", () => {
    expect(OWNER_ROLES).toBe(0x1110000000000000000000000000000001100000n);
  });
});

describe('registerPlan', () => {
  const other = '0x945D639e2f7Ae1a5da8a9817E07f7C499095F061';

  it('registers a free name', () => {
    expect(registerPlan(operator, false, null)).toBe('register');
    expect(registerPlan(null, false, null)).toBe('register');
  });

  it('resumes with the records alone when the owner already holds the name', () => {
    expect(registerPlan(operator, true, operator.toLowerCase() as `0x${string}`)).toBe('records');
  });

  it('refuses a name someone else holds', () => {
    expect(registerPlan(operator, true, other)).toBe('taken');
  });

  it('never resumes a reserved name', () => {
    expect(registerPlan(null, true, null)).toBe('taken');
    expect(registerPlan(operator, true, null)).toBe('taken');
  });
});
