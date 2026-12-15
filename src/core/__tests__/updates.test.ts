import { describe, expect, it } from 'vitest';

import { checkForUpdate, parseBuild } from '../../state/updates';

const release = (tag: string, assets: unknown[] = [{ name: 'GR-Yaris-Scope.apk', browser_download_url: 'https://github.com/o/r/releases/download/x/GR-Yaris-Scope.apk' }]) =>
  async () => ({ ok: true, json: async () => ({ tag_name: tag, assets }) });

describe('update check', () => {
  it('parses build tags', () => {
    expect(parseBuild('build-12')).toBe(12);
    expect(parseBuild('v1.2')).toBeNull();
    expect(parseBuild('build-')).toBeNull();
  });

  it('offers a newer build with its APK link', async () => {
    expect(await checkForUpdate(release('build-14'), 'o/r', 12)).toEqual({
      build: 14,
      apkUrl: 'https://github.com/o/r/releases/download/x/GR-Yaris-Scope.apk',
    });
  });

  it('stays quiet when up to date or ahead', async () => {
    expect(await checkForUpdate(release('build-12'), 'o/r', 12)).toBeNull();
    expect(await checkForUpdate(release('build-3'), 'o/r', 12)).toBeNull();
  });

  it('never nags development builds or builds without a repo', async () => {
    expect(await checkForUpdate(release('build-99'), 'o/r', Number.NaN)).toBeNull();
    expect(await checkForUpdate(release('build-99'), undefined, 1)).toBeNull();
  });

  it('ignores failures, odd tags, missing APKs and foreign download hosts', async () => {
    expect(await checkForUpdate(async () => ({ ok: false, json: async () => ({}) }), 'o/r', 1)).toBeNull();
    expect(await checkForUpdate(async () => { throw new Error('offline'); }, 'o/r', 1)).toBeNull();
    expect(await checkForUpdate(release('nightly'), 'o/r', 1)).toBeNull();
    expect(await checkForUpdate(release('build-5', []), 'o/r', 1)).toBeNull();
    expect(await checkForUpdate(release('build-5', [{ name: 'a.apk', browser_download_url: 'https://evil.example/a.apk' }]), 'o/r', 1)).toBeNull();
  });
});
