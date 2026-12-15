/**
 * Update check against the GitHub releases of this project.
 *
 * Every push builds a release called "build-N" with the APK attached. The build number N is baked into the app at
 * build time (EXPO_PUBLIC_BUILD). Local development builds have no number and never ask for an update.
 */

export const BUILD: number = Number(process.env.EXPO_PUBLIC_BUILD ?? NaN);
export const UPDATE_REPO: string | undefined = process.env.EXPO_PUBLIC_UPDATE_REPO || undefined;

export interface UpdateInfo {
  build: number;
  apkUrl: string;
}

/** "build-12" -> 12 */
export function parseBuild(tag: string): number | null {
  const m = /^build-(\d+)$/.exec(tag.trim());
  return m ? Number(m[1]) : null;
}

type Fetcher = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<{
  ok: boolean;
  json(): Promise<unknown>;
}>;

/** Returns the newer release, or null when up to date, offline, or anything looks off. Never throws. */
export async function checkForUpdate(
  fetcher: Fetcher = fetch as unknown as Fetcher,
  repo: string | undefined = UPDATE_REPO,
  current: number = BUILD,
  timeoutMs = 6000,
): Promise<UpdateInfo | null> {
  if (!repo || !Number.isFinite(current)) return null;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetcher(`https://api.github.com/repos/${repo}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json' },
      signal: ctl.signal,
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { tag_name?: unknown; assets?: Array<{ name?: unknown; browser_download_url?: unknown }> };
    const build = typeof body.tag_name === 'string' ? parseBuild(body.tag_name) : null;
    if (build === null || build <= current) return null;
    const apk = body.assets?.find((a) => typeof a.name === 'string' && a.name.endsWith('.apk'));
    const url = apk?.browser_download_url;
    if (typeof url !== 'string' || !url.startsWith('https://github.com/')) return null;
    return { build, apkUrl: url };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
