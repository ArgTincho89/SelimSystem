const { compareVersions } = require('../../scripts/check-deploy-version.cjs');

describe('Production release versions', () => {
  it('compares stable versions by their numeric components', () => {
    expect(compareVersions('1.26.1', '1.26.0')).toBe(1);
    expect(compareVersions('1.30.0', '1.9.99')).toBe(1);
    expect(compareVersions('1.26.0', '1.26.0')).toBe(0);
    expect(compareVersions('1.25.99', '1.26.0')).toBe(-1);
  });

  it('rejects invalid versions and prereleases for production', () => {
    expect(() => compareVersions('1.26.0-beta.1', '1.25.0')).toThrow('stable');
    expect(() => compareVersions('1.26', '1.25.0')).toThrow('stable');
  });
});
