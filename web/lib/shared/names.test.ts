import { describe, expect, it } from 'vitest';
import { hostName, validLabel } from './names';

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
