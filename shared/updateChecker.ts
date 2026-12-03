import {
  APP_VERSION,
  type UpdateCheckResult,
} from './localDataContract.ts';

export interface SemverParts {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

export interface PlatformTargetInfo {
  id: 'windows-x64' | 'macos-arm64' | 'macos-x64' | 'linux-x64';
  label: string;
}

export function resolvePlatformTarget(
  platform: string,
  arch: string,
): { id: PlatformTargetInfo['id'] | null; label: string } {
  if (platform === 'win32' && arch === 'x64') {
    return { id: 'windows-x64', label: 'Windows (x64)' };
  }
  if (platform === 'darwin' && arch === 'arm64') {
    return { id: 'macos-arm64', label: 'macOS Apple Silicon (ARM64)' };
  }
  if (platform === 'darwin' && arch === 'x64') {
    return { id: 'macos-x64', label: 'macOS Intel (x64)' };
  }
  if (platform === 'linux' && arch === 'x64') {
    return { id: 'linux-x64', label: 'Linux (x64)' };
  }
  return { id: null, label: `${platform}/${arch}` };
}

export function parseSemver(raw: string): SemverParts | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().replace(/^v/i, '');
  const withoutBuild = trimmed.split('+')[0];
  const [core, ...preParts] = withoutBuild.split('-');
  const segments = core.split('.');
  if (segments.length !== 3) return null;

  const nums = segments.map((s) => {
    if (!/^(0|[1-9]\d*)$/.test(s)) return NaN;
    return Number(s);
  });
  if (nums.some((n) => !Number.isInteger(n) || n < 0)) return null;

  const preRaw = preParts.join('-');
  const prerelease = preRaw
    ? preRaw
        .split('.')
        .map((p) => p.trim())
        .filter(Boolean)
    : [];

  return {
    major: nums[0],
    minor: nums[1],
    patch: nums[2],
    prerelease,
  };
}

export function compareSemver(aRaw: string, bRaw: string): number {
  const a = parseSemver(aRaw);
  const b = parseSemver(bRaw);
  if (!a || !b) {
    throw new Error(`Invalid semver comparison: "${aRaw}" vs "${bRaw}"`);
  }

  if (a.major !== b.major) return a.major > b.major ? 1 : -1;
  if (a.minor !== b.minor) return a.minor > b.minor ? 1 : -1;
  if (a.patch !== b.patch) return a.patch > b.patch ? 1 : -1;

  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0;
  if (a.prerelease.length === 0) return 1;
  if (b.prerelease.length === 0) return -1;

  const maxLen = Math.max(a.prerelease.length, b.prerelease.length);
  for (let i = 0; i < maxLen; i += 1) {
    const segA = a.prerelease[i];
    const segB = b.prerelease[i];
    if (segA === undefined) return -1;
    if (segB === undefined) return 1;
    const numA = /^\d+$/.test(segA) ? Number(segA) : null;
    const numB = /^\d+$/.test(segB) ? Number(segB) : null;
    if (numA !== null && numB !== null) {
      if (numA !== numB) return numA > numB ? 1 : -1;
    } else if (numA !== null) {
      return -1;
    } else if (numB !== null) {
      return 1;
    } else if (segA !== segB) {
      return segA > segB ? 1 : -1;
    }
  }
  return 0;
}

export function isNewerVersion(currentVersion: string, candidateVersion: string): boolean {
  const cur = parseSemver(currentVersion);
  const cand = parseSemver(candidateVersion);
  if (!cur || !cand) return false;
  return (
    compareSemver(
      candidateVersion.trim().replace(/^v/i, ''),
      currentVersion.trim().replace(/^v/i, ''),
    ) > 0
  );
}

function isSafeDownloadUrl(rawUrl: unknown, allowLoopbackHttp: boolean): rawUrl is string {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'https:') return true;
    if (
      allowLoopbackHttp &&
      parsed.protocol === 'http:' &&
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost')
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

interface GitHubAssetLike {
  name?: unknown;
  browser_download_url?: unknown;
  size?: unknown;
}

interface GitHubReleaseLike {
  tag_name?: unknown;
  name?: unknown;
  body?: unknown;
  html_url?: unknown;
  draft?: unknown;
  prerelease?: unknown;
  published_at?: unknown;
  assets?: unknown;
}

function sanitizeReleaseNotes(rawBody: unknown): string | null {
  if (typeof rawBody !== 'string') return null;
  const trimmed = rawBody.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, 1200);
}

export function evaluateGitHubReleasesPayload(
  payload: unknown,
  options: {
    currentVersion?: string;
    platform?: string;
    arch?: string;
    allowLoopbackHttp?: boolean;
    now?: number;
  } = {},
): UpdateCheckResult {
  const currentVersion = options.currentVersion ?? APP_VERSION;
  const platform = options.platform ?? 'unknown';
  const arch = options.arch ?? 'unknown';
  const target = resolvePlatformTarget(platform, arch);
  const checkedAt = options.now ?? Date.now();
  const allowLoopback = Boolean(options.allowLoopbackHttp);

  const list = Array.isArray(payload)
    ? payload
    : payload && typeof payload === 'object' && 'tag_name' in payload
      ? [payload]
      : null;

  if (!list) {
    return {
      status: 'invalid_response',
      currentVersion,
      platform,
      arch,
      targetLabel: target.label,
      latestVersion: null,
      releaseName: null,
      releaseNotes: null,
      releaseUrl: null,
      assetName: null,
      assetDownloadUrl: null,
      assetSizeBytes: null,
      publishedAt: null,
      checkedAt,
      message: 'Phản hồi từ kênh phát hành không đúng định dạng mong đợi.',
    };
  }

  const validStableReleases: {
    release: GitHubReleaseLike;
    version: string;
    semver: SemverParts;
  }[] = [];

  for (const item of list) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rel = item as GitHubReleaseLike;
    if (rel.draft === true || rel.prerelease === true) continue;
    if (typeof rel.tag_name !== 'string') continue;
    const parsed = parseSemver(rel.tag_name);
    if (!parsed || parsed.prerelease.length > 0) continue;
    if (!isSafeDownloadUrl(rel.html_url, allowLoopback)) continue;

    validStableReleases.push({
      release: rel,
      version: `${parsed.major}.${parsed.minor}.${parsed.patch}`,
      semver: parsed,
    });
  }

  if (validStableReleases.length === 0) {
    if (list.length === 0) {
      return {
        status: 'up_to_date',
        currentVersion,
        platform,
        arch,
        targetLabel: target.label,
        latestVersion: currentVersion,
        releaseName: null,
        releaseNotes: null,
        releaseUrl: null,
        assetName: null,
        assetDownloadUrl: null,
        assetSizeBytes: null,
        publishedAt: null,
        checkedAt,
        message: 'Chưa có phiên bản phát hành ổn định mới hơn.',
      };
    }
    const hasRecognizableReleaseShape = list.some(
      (item) =>
        item &&
        typeof item === 'object' &&
        !Array.isArray(item) &&
        typeof (item as GitHubReleaseLike).tag_name === 'string',
    );
    if (!hasRecognizableReleaseShape) {
      return {
        status: 'invalid_response',
        currentVersion,
        platform,
        arch,
        targetLabel: target.label,
        latestVersion: null,
        releaseName: null,
        releaseNotes: null,
        releaseUrl: null,
        assetName: null,
        assetDownloadUrl: null,
        assetSizeBytes: null,
        publishedAt: null,
        checkedAt,
        message: 'Dữ liệu phát hành không hợp lệ hoặc thiếu tag_name.',
      };
    }
    return {
      status: 'up_to_date',
      currentVersion,
      platform,
      arch,
      targetLabel: target.label,
      latestVersion: currentVersion,
      releaseName: null,
      releaseNotes: null,
      releaseUrl: null,
      assetName: null,
      assetDownloadUrl: null,
      assetSizeBytes: null,
      publishedAt: null,
      checkedAt,
      message: 'Hiện tại chỉ có bản thử nghiệm/nháp; bạn đang dùng bản ổn định mới nhất.',
    };
  }

  validStableReleases.sort((a, b) => compareSemver(b.version, a.version));
  const latest = validStableReleases[0];
  const releaseUrl = String(latest.release.html_url);
  const releaseName =
    typeof latest.release.name === 'string' && latest.release.name.trim()
      ? latest.release.name.trim()
      : `DB Studio v${latest.version}`;
  const releaseNotes = sanitizeReleaseNotes(latest.release.body);
  const publishedAt =
    typeof latest.release.published_at === 'string' ? latest.release.published_at : null;

  const isNewer = isNewerVersion(currentVersion, latest.version);

  let matchedAssetName: string | null = null;
  let matchedAssetUrl: string | null = null;
  let matchedAssetSize: number | null = null;

  if (target.id && Array.isArray(latest.release.assets)) {
    for (const rawAsset of latest.release.assets) {
      if (!rawAsset || typeof rawAsset !== 'object') continue;
      const asset = rawAsset as GitHubAssetLike;
      if (typeof asset.name !== 'string') continue;
      const lower = asset.name.toLowerCase();
      if (!lower.endsWith('.zip')) continue;
      if (!lower.includes(target.id)) continue;
      if (!isSafeDownloadUrl(asset.browser_download_url, allowLoopback)) continue;
      matchedAssetName = asset.name;
      matchedAssetUrl = asset.browser_download_url;
      matchedAssetSize =
        typeof asset.size === 'number' && Number.isFinite(asset.size) ? asset.size : null;
      break;
    }
  }

  if (!isNewer) {
    return {
      status: 'up_to_date',
      currentVersion,
      platform,
      arch,
      targetLabel: target.label,
      latestVersion: latest.version,
      releaseName,
      releaseNotes,
      releaseUrl,
      assetName: matchedAssetName,
      assetDownloadUrl: matchedAssetUrl,
      assetSizeBytes: matchedAssetSize,
      publishedAt,
      checkedAt,
      message: `Bạn đang sử dụng phiên bản mới nhất (v${currentVersion}).`,
    };
  }

  return {
    status: 'update_available',
    currentVersion,
    platform,
    arch,
    targetLabel: target.label,
    latestVersion: latest.version,
    releaseName,
    releaseNotes,
    releaseUrl,
    assetName: matchedAssetName,
    assetDownloadUrl: matchedAssetUrl,
    assetSizeBytes: matchedAssetSize,
    publishedAt,
    checkedAt,
    message: `Đã có phiên bản mới v${latest.version} (hiện tại: v${currentVersion}).`,
  };
}

export const ONE_DAY_MS = 24 * 60 * 60 * 1000;

export function shouldRunDailyUpdateCheck(
  lastCheckedAt: number | null | undefined,
  now = Date.now(),
): boolean {
  if (!lastCheckedAt || !Number.isFinite(lastCheckedAt) || lastCheckedAt <= 0) {
    return true;
  }
  return now - lastCheckedAt >= ONE_DAY_MS;
}

export interface CheckGitHubUpdatesOptions {
  currentVersion?: string;
  platform?: string;
  arch?: string;
  repoSlug?: string | null;
  apiUrlOverride?: string | null;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export async function checkGitHubUpdates(
  options: CheckGitHubUpdatesOptions = {},
): Promise<UpdateCheckResult> {
  const currentVersion = options.currentVersion ?? APP_VERSION;
  const platform = options.platform ?? 'unknown';
  const arch = options.arch ?? 'unknown';
  const target = resolvePlatformTarget(platform, arch);
  const checkedAt = Date.now();
  const timeoutMs = options.timeoutMs ?? 3500;
  const fetchFn = options.fetchImpl ?? globalThis.fetch;

  const rawOverride = options.apiUrlOverride?.trim() || null;
  const rawSlug = options.repoSlug?.trim() || null;

  if (!rawOverride && !rawSlug) {
    return {
      status: 'repo_not_configured',
      currentVersion,
      platform,
      arch,
      targetLabel: target.label,
      latestVersion: null,
      releaseName: null,
      releaseNotes: null,
      releaseUrl: null,
      assetName: null,
      assetDownloadUrl: null,
      assetSizeBytes: null,
      publishedAt: null,
      checkedAt,
      message:
        'Kênh phát hành công khai chưa được cấu hình cho bản đóng gói này. Vui lòng kiểm tra bản mới thủ công từ trang phát hành của khóa học.',
    };
  }

  let targetUrl: string;
  let allowLoopbackHttp = false;
  if (rawOverride) {
    if (!isSafeDownloadUrl(rawOverride, true)) {
      return {
        status: 'invalid_response',
        currentVersion,
        platform,
        arch,
        targetLabel: target.label,
        latestVersion: null,
        releaseName: null,
        releaseNotes: null,
        releaseUrl: null,
        assetName: null,
        assetDownloadUrl: null,
        assetSizeBytes: null,
        publishedAt: null,
        checkedAt,
        message: 'URL kiểm tra cập nhật không hợp lệ.',
      };
    }
    const parsedOverride = new URL(rawOverride);
    allowLoopbackHttp =
      parsedOverride.protocol === 'http:' &&
      (parsedOverride.hostname === '127.0.0.1' || parsedOverride.hostname === 'localhost');
    targetUrl = rawOverride;
  } else {
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(rawSlug!)) {
      return {
        status: 'repo_not_configured',
        currentVersion,
        platform,
        arch,
        targetLabel: target.label,
        latestVersion: null,
        releaseName: null,
        releaseNotes: null,
        releaseUrl: null,
        assetName: null,
        assetDownloadUrl: null,
        assetSizeBytes: null,
        publishedAt: null,
        checkedAt,
        message: 'Định danh repository GitHub không hợp lệ.',
      };
    }
    targetUrl = `https://api.github.com/repos/${rawSlug}/releases?per_page=10`;
  }

  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchFn(targetUrl, {
      method: 'GET',
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': `DB-Studio-GK2/${currentVersion}`,
      },
      signal: controller.signal,
    });

    if (response.status === 401 || response.status === 403 || response.status === 404) {
      return {
        status: 'private_or_unauthorized',
        currentVersion,
        platform,
        arch,
        targetLabel: target.label,
        latestVersion: null,
        releaseName: null,
        releaseNotes: null,
        releaseUrl: rawSlug ? `https://github.com/${rawSlug}/releases` : null,
        assetName: null,
        assetDownloadUrl: null,
        assetSizeBytes: null,
        publishedAt: null,
        checkedAt,
        message:
          'Không thể truy cập GitHub Releases (kho lưu trữ có thể đang ở chế độ riêng tư hoặc bị giới hạn tốc độ). DB Studio không lưu thông tin đăng nhập GitHub — vui lòng kiểm tra cập nhật thủ công.',
      };
    }

    if (!response.ok) {
      return {
        status: 'offline_or_unreachable',
        currentVersion,
        platform,
        arch,
        targetLabel: target.label,
        latestVersion: null,
        releaseName: null,
        releaseNotes: null,
        releaseUrl: rawSlug ? `https://github.com/${rawSlug}/releases` : null,
        assetName: null,
        assetDownloadUrl: null,
        assetSizeBytes: null,
        publishedAt: null,
        checkedAt,
        message: `Máy chủ phát hành tạm thời không phản hồi (HTTP ${response.status}).`,
      };
    }

    let parsed: unknown;
    try {
      parsed = await response.json();
    } catch {
      return {
        status: 'invalid_response',
        currentVersion,
        platform,
        arch,
        targetLabel: target.label,
        latestVersion: null,
        releaseName: null,
        releaseNotes: null,
        releaseUrl: null,
        assetName: null,
        assetDownloadUrl: null,
        assetSizeBytes: null,
        publishedAt: null,
        checkedAt,
        message: 'Phản hồi từ máy chủ phát hành không phải JSON hợp lệ.',
      };
    }

    return evaluateGitHubReleasesPayload(parsed, {
      currentVersion,
      platform,
      arch,
      allowLoopbackHttp,
      now: checkedAt,
    });
  } catch {
    return {
      status: 'offline_or_unreachable',
      currentVersion,
      platform,
      arch,
      targetLabel: target.label,
      latestVersion: null,
      releaseName: null,
      releaseNotes: null,
      releaseUrl: rawSlug ? `https://github.com/${rawSlug}/releases` : null,
      assetName: null,
      assetDownloadUrl: null,
      assetSizeBytes: null,
      publishedAt: null,
      checkedAt,
      message:
        'Không thể kiểm tra cập nhật lúc này (ngoại tuyến hoặc hết thời gian chờ). Bạn vẫn có thể học bình thường.',
    };
  } finally {
    globalThis.clearTimeout(timer);
  }
}
