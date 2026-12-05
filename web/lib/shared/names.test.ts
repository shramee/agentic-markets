import { describe, expect, it } from 'vitest';
import { dnsEncode, hostName, validLabel } from './names';

describe('hostName', () => {
  it('names an agent after its project folder and device', () => {
    expect(hostName('Shramees-MacBook-Pro.local', '/Users/me/www/Research Bot')).toBe('research-bot-shramees-ma');
    expect(hostName('studio', 'C:\\work\\trader')).toBe('trader-studio');
  });

  it('always yields a valid name', () => {
    for (const [device, path] of [
      ['✨', '/'],
      ['a', '/x'],
      ['very-long-device-name-that-goes-on', '/projects/an-extremely-long-project-folder-name'],
    ]) {
      expect(validLabel(hostName(device, path)), `${device} ${path} -> ${hostName(device, path)}`).toBe(true);
    }
  });
});

describe('dnsEncode', () => {
  it('writes each label with its length byte and ends with the root', () => {
    expect(dnsEncode('operator.agent.mistcash.eth')).toBe('0x086f70657261746f72056167656e74086d697374636173680365746800');
  });
});
