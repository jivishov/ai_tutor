import { ExternalUrlPolicyError, parseExternalHttpsUrl } from "./url-policy.js";

export interface YouTubeVideoIdentity {
  readonly canonicalWatchUrl: string;
  readonly videoId: string;
}

const videoIdPattern = /^[A-Za-z0-9_-]{11}$/;
const standardHosts = new Set(["youtube.com", "www.youtube.com", "m.youtube.com"]);

export function normalizeYouTubeUrl(rawUrl: string): YouTubeVideoIdentity {
  let url: URL;
  try {
    url = parseExternalHttpsUrl(rawUrl);
  } catch (error) {
    throw youtubeIdentityError(error);
  }

  const hostname = url.hostname.toLowerCase();
  let videoId: string | null = null;
  if (hostname === "youtu.be") {
    videoId = singlePathSegment(url.pathname);
  } else if (hostname === "www.youtube-nocookie.com") {
    videoId = pathVideoId(url.pathname, "embed");
  } else if (standardHosts.has(hostname)) {
    if (url.pathname === "/watch") {
      const ids = url.searchParams.getAll("v");
      videoId = ids.length === 1 ? ids[0] ?? null : null;
    } else {
      videoId = pathVideoId(url.pathname, "shorts")
        ?? pathVideoId(url.pathname, "embed")
        ?? pathVideoId(url.pathname, "live");
    }
  }

  if (videoId === null || !videoIdPattern.test(videoId)) throw new ExternalUrlPolicyError("url_invalid");
  return { videoId, canonicalWatchUrl: `https://www.youtube.com/watch?v=${videoId}` };
}

export function youtubeNoCookieEmbedUrl(identity: YouTubeVideoIdentity): string {
  if (!videoIdPattern.test(identity.videoId)) throw new ExternalUrlPolicyError("url_invalid");
  return `https://www.youtube-nocookie.com/embed/${identity.videoId}`;
}

function singlePathSegment(pathname: string): string | null {
  const match = /^\/([^/]+)\/?$/.exec(pathname);
  return match?.[1] ?? null;
}

function pathVideoId(pathname: string, prefix: string): string | null {
  const match = new RegExp(`^/${prefix}/([^/]+)/?$`).exec(pathname);
  return match?.[1] ?? null;
}

function youtubeIdentityError(error: unknown): ExternalUrlPolicyError {
  return error instanceof ExternalUrlPolicyError
    ? new ExternalUrlPolicyError(error.code, { cause: error })
    : new ExternalUrlPolicyError("url_invalid", { cause: error });
}
