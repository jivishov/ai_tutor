import { describe, expect, it } from "vitest";
import { normalizeYouTubeUrl, youtubeNoCookieEmbedUrl } from "./youtube-identity.js";

const videoId = "dQw4w9WgXcQ";

describe("YouTube identity normalization", () => {
  it.each([
    `https://www.youtube.com/watch?v=${videoId}`,
    `https://youtube.com/watch?v=${videoId}&t=30`,
    `https://m.youtube.com/watch?v=${videoId}`,
    `https://youtu.be/${videoId}?si=tracking-is-discarded`,
    `https://www.youtube.com/shorts/${videoId}`,
    `https://www.youtube.com/embed/${videoId}`,
    `https://www.youtube.com/live/${videoId}`,
    `https://www.youtube-nocookie.com/embed/${videoId}`
  ])("normalizes %s to one canonical identity", (rawUrl) => {
    expect(normalizeYouTubeUrl(rawUrl)).toEqual({
      canonicalWatchUrl: `https://www.youtube.com/watch?v=${videoId}`,
      videoId
    });
  });

  it.each([
    `http://www.youtube.com/watch?v=${videoId}`,
    `https://user:secret@www.youtube.com/watch?v=${videoId}`,
    `https://www.youtube.com/watch?v=${videoId}#fragment`,
    `https://www.youtube.com:444/watch?v=${videoId}`,
    `https://www.youtube.com.evil.test/watch?v=${videoId}`,
    `https://youtube.example/watch?v=${videoId}`,
    "https://www.youtube.com/playlist?list=PL123",
    `https://www.youtube.com/watch?v=${videoId}&v=aaaaaaaaaaa`,
    "https://www.youtube.com/watch?v=too-short",
    `https://youtu.be/${videoId}/extra`,
    `https://www.youtube.com//embed//${videoId}`,
    `https://www.youtube-nocookie.com/watch?v=${videoId}`,
    `https://youtube-nocookie.com/embed/${videoId}`,
    `https://www.youtube.com/channel/${videoId}`
  ])("rejects ambiguous or untrusted URL %s", (rawUrl) => {
    expect(() => normalizeYouTubeUrl(rawUrl)).toThrowError(expect.objectContaining({ code: expect.any(String) }));
  });

  it("derives the only allowed privacy-enhanced embed origin from a validated identity", () => {
    expect(youtubeNoCookieEmbedUrl(normalizeYouTubeUrl(`https://youtu.be/${videoId}`))).toBe(
      `https://www.youtube-nocookie.com/embed/${videoId}`
    );
  });

  it("does not accept an unvalidated video id for embed derivation", () => {
    expect(() => youtubeNoCookieEmbedUrl({ canonicalWatchUrl: "https://www.youtube.com", videoId: "../escape" })).toThrowError(
      expect.objectContaining({ code: "url_invalid" })
    );
  });
});
