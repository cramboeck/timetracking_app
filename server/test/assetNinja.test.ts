import { describe, it, expect } from 'vitest';
import { ninjaTimestamp, extractSystemInfo } from '../src/utils/ninjaData';


describe('ninjaTimestamp', () => {
  it('liest Epoch-Sekunden (auch mit Nachkommastellen)', () => {
    expect(ninjaTimestamp(1764576000)?.toISOString()).toBe('2025-12-01T08:00:00.000Z');
    expect(ninjaTimestamp(1764576000.25)?.getUTCFullYear()).toBe(2025);
    expect(ninjaTimestamp('1764576000')?.toISOString()).toBe('2025-12-01T08:00:00.000Z');
  });
  it('liest Epoch-Millisekunden und ISO-Text', () => {
    expect(ninjaTimestamp(1764576000000)?.toISOString()).toBe('2025-12-01T08:00:00.000Z');
    expect(ninjaTimestamp('2026-11-30T10:00:00Z')?.toISOString()).toBe('2026-11-30T10:00:00.000Z');
  });
  it('liefert null bei leeren oder unbrauchbaren Werten', () => {
    expect(ninjaTimestamp(null)).toBeNull();
    expect(ninjaTimestamp('')).toBeNull();
    expect(ninjaTimestamp(0)).toBeNull();
    expect(ninjaTimestamp('kein Datum')).toBeNull();
  });
});

describe('extractSystemInfo', () => {
  it('liest Hardware und Betriebssystem aus devices-detailed', () => {
    const info = extractSystemInfo({
      os: { name: 'Windows 11 Professional Edition', buildNumber: '26100', releaseId: '24H2', architecture: '64-bit', lastBootTime: 1764576000, needsReboot: true },
      system: { manufacturer: 'LENOVO', model: '21HD', domain: 'firma.local' },
      processors: [{ name: 'Intel Core i7-1365U', numCores: 10 }],
      memory: { capacity: 17179869184 },
      volumes: [
        { name: 'C:', label: 'System', capacity: 512110190592, freeSpace: 128027547648 },
        { name: 'X:', capacity: 0 },
      ],
      ipAddresses: ['fe80::1', '192.168.10.24'],
    });
    expect(info.osName).toBe('Windows 11 Professional Edition');
    expect(info.osBuild).toBe('26100');
    expect(info.osRelease).toBe('24H2');
    expect(info.lastBoot).toBe('2025-12-01T08:00:00.000Z');
    expect(info.needsReboot).toBe(true);
    expect(info.processor).toBe('Intel Core i7-1365U');
    expect(info.cores).toBe(10);
    expect(info.memoryGb).toBe(16);
    expect(info.privateIp).toBe('192.168.10.24');
    expect(info.volumes).toEqual([{ name: 'C: (System)', capacityGb: 476.9, freeGb: 119.2 }]);
  });
  it('findet die interne IP auch in den Netzwerkkarten', () => {
    const info = extractSystemInfo({ nics: [{ ipAddress: ['169.254.1.1', '10.0.0.5'] }] });
    expect(info.privateIp).toBe('10.0.0.5');
  });
  it('kommt mit leeren Gerätedaten aus', () => {
    const info = extractSystemInfo({});
    expect(info.osName).toBeNull();
    expect(info.memoryGb).toBeNull();
    expect(info.volumes).toEqual([]);
    expect(info.needsReboot).toBeNull();
  });
});
