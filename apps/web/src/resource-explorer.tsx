import { useId, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type {
  PublicGroundedResource,
  PublicProviderAuthorizationChallenge,
  PublicResourceCollection,
  PublicReviewedMedia
} from "@atlas/contracts";

export type ResourceExplorerRequest =
  | { kind: "request_resources" }
  | { kind: "confirm_pro"; proConfirmationNonce: string };

export type ResourceExplorerProps = {
  collection: PublicResourceCollection;
  onRequest: (request: ResourceExplorerRequest) => void;
  proChallenge?: PublicProviderAuthorizationChallenge | null;
  pending?: boolean;
};

/**
 * An optional, projection-neutral resource branch. The parent owns every
 * canonical resource transition; this component owns disclosure state only.
 */
export function ResourceExplorer({ collection, onRequest, proChallenge = null, pending = false }: ResourceExplorerProps) {
  const headingId = useId();
  const [dismissedChallengeJobId, setDismissedChallengeJobId] = useState<string | null>(null);
  const resources = [collection.recommendation, ...collection.alternatives].filter(
    (resource): resource is PublicGroundedResource => resource !== null
  );
  const validChallenge = isResourceChallenge(proChallenge) ? proChallenge : null;
  const challengeIsVisible = validChallenge !== null && dismissedChallengeJobId !== validChallenge.jobId;

  return (
    <section aria-labelledby={headingId} aria-busy={pending} style={styles.shell} data-resource-status={collection.status}>
      <details>
        <summary style={styles.summary}>
          <span>
            <span style={styles.eyebrow}>Optional Explore branch</span>
            <strong id={headingId} style={styles.heading}>Grounded resources</strong>
          </span>
          <span style={styles.statusBadge}>{pending ? "Working" : shortStatus(collection)}</span>
        </summary>

        <div style={styles.body}>
          <p style={styles.nonEvidence}>
            <strong>Not evidence:</strong> Resources, media, citations, and link activity never count as an answer,
            attempt, or demonstration of learning.
          </p>

          <div aria-live="polite" aria-atomic="true" style={styles.statusRegion}>
            <p style={styles.statusCopy}>{statusMessage(collection, resources.length)}</p>
            {pending ? <p style={styles.quietCopy}>The optional resource operation is running. The active lesson remains usable.</p> : requestControl(collection, onRequest)}
          </div>

          {collection.status === "awaiting_confirmation" ? (
            challengeIsVisible && validChallenge ? (
              <ProResourceConfirmation
                challenge={validChallenge}
                pending={pending}
                onCancel={() => setDismissedChallengeJobId(validChallenge.jobId)}
                onConfirm={() => onRequest({ kind: "confirm_pro", proConfirmationNonce: validChallenge.nonce })}
              />
            ) : validChallenge ? (
              <button
                type="button"
                style={styles.textButton}
                onClick={() => setDismissedChallengeJobId(null)}
              >
                Review exact Pro confirmation
              </button>
            ) : (
              <div style={styles.playerFallback}>
                <p role="status" style={styles.quietCopy}>
                  Reloaded safely. Retrieve a fresh view of the exact pending confirmation; this does not start the provider call.
                </p>
                <button type="button" style={styles.secondaryButton} onClick={() => onRequest({ kind: "request_resources" })}>
                  Review exact Pro confirmation
                </button>
              </div>
            )
          ) : null}

          {collection.status === "complete" && resources.length > 0 ? (
            <div style={styles.results}>
              {collection.recommendation ? (
                <section aria-labelledby={`${headingId}-recommendation`}>
                  <p id={`${headingId}-recommendation`} style={styles.sectionLabel}>Recommended</p>
                  <ResourceCard resource={collection.recommendation} />
                </section>
              ) : null}

              {collection.alternatives.length > 0 ? (
                <details style={styles.alternatives}>
                  <summary style={styles.alternativesSummary}>
                    {collection.alternatives.length} grounded {plural(collection.alternatives.length, "alternative")}
                  </summary>
                  <div style={styles.cardGrid}>
                    {collection.alternatives.map((resource) => (
                      <ResourceCard key={resource.id} resource={resource} />
                    ))}
                  </div>
                </details>
              ) : null}
            </div>
          ) : null}
        </div>
      </details>
    </section>
  );
}

export function ReviewedMedia({ media, sourceUrl, title }: {
  media: PublicReviewedMedia;
  sourceUrl: string;
  title: string;
}) {
  const [started, setStarted] = useState(false);
  const [failed, setFailed] = useState(false);
  const playButtonRef = useRef<HTMLButtonElement>(null);
  const restoreFocusRef = useRef(false);
  const videoId = media.embedEligible ? reviewedYoutubeVideoId(media) : null;
  const safeSourceUrl = videoId
    ? `https://www.youtube.com/watch?v=${videoId}`
    : safeHttpsUrl(sourceUrl);
  const embedUrl = videoId ? `https://www.youtube-nocookie.com/embed/${videoId}` : null;

  function returnToFallback(didFail: boolean): void {
    restoreFocusRef.current = true;
    setFailed(didFail);
    setStarted(false);
    queueMicrotask(() => {
      if (restoreFocusRef.current && playButtonRef.current) {
        playButtonRef.current.focus();
        restoreFocusRef.current = false;
      }
    });
  }

  return (
    <section aria-label={`Reviewed media for ${title}`} style={styles.mediaShell}>
      <div style={styles.mediaHeader}>
        <span style={styles.reviewedBadge}>Content reviewed</span>
        <span style={styles.quietInline}>
          <time dateTime={media.reviewedAt}>Reviewed {media.reviewedAt.slice(0, 10)}</time> · {captionLabel(media.captionStatus)}
        </span>
      </div>

      <p role="note" style={styles.classificationNote}>
        {media.targetExplanationClassification === "contains_target_explanation" ? (
          <><strong>Contains a target explanation.</strong> Use it only as optional support; viewing it never counts as evidence.</>
        ) : (
          <><strong>Reviewed as non-explanatory.</strong> Viewing it still never counts as evidence.</>
        )}
      </p>

      {embedUrl ? (
        started ? (
          <div style={styles.playerShell}>
            <div style={styles.playerActions}>
              <span>Privacy-enhanced YouTube player</span>
              <div style={styles.actionRow}>
                <button type="button" style={styles.textButton} onClick={() => returnToFallback(true)}>
                  Player unavailable
                </button>
                <button type="button" style={styles.textButton} onClick={() => returnToFallback(false)}>
                  Close video
                </button>
              </div>
            </div>
            <iframe
              src={embedUrl}
              title={`Reviewed video: ${title}`}
              loading="lazy"
              referrerPolicy="strict-origin-when-cross-origin"
              sandbox="allow-scripts allow-same-origin allow-presentation"
              allow="encrypted-media; picture-in-picture"
              allowFullScreen
              onError={() => returnToFallback(true)}
              onErrorCapture={() => returnToFallback(true)}
              style={styles.iframe}
            />
          </div>
        ) : (
          <div style={styles.playerFallback}>
            {failed ? <p role="alert" style={styles.failureCopy}>The embedded player did not load. The text alternative and source link remain available.</p> : null}
            <button
              ref={playButtonRef}
              type="button"
              style={styles.secondaryButton}
              onClick={() => {
                setFailed(false);
                setStarted(true);
              }}
            >
              Load reviewed video
            </button>
            <small>The player loads only after this action. It never autoplays.</small>
          </div>
        )
      ) : (
        <p role="note" style={styles.quietCopy}>This reviewed item has no approved external player. Use the text alternative or source link.</p>
      )}

      <div role="note" aria-label="Semantic media alternative" style={styles.semanticAlternative}>
        <strong>Text alternative</strong>
        <p>{media.semanticAlternative}</p>
      </div>

      {safeSourceUrl ? <ExternalLink href={safeSourceUrl}>Open the source page</ExternalLink> : <span>Source link unavailable.</span>}
    </section>
  );
}

function ResourceCard({ resource }: { resource: PublicGroundedResource }) {
  const safeUrl = safeHttpsUrl(resource.url);
  const reviewedMedia = resource.kind === "video" ? resource.reviewedMedia : null;

  return (
    <article style={styles.card} data-resource-kind={resource.kind}>
      <div style={styles.cardTopline}>
        <span style={styles.kindLabel}>{resource.kind}</span>
        <span>{availabilityLabel(resource)}</span>
      </div>
      <h3 style={styles.cardTitle}>{resource.title}</h3>
      <p style={styles.sourceLabel}>{resource.sourceLabel}</p>
      <p style={styles.basis}>{resource.recommendationBasis}</p>
      <p style={styles.citation}>
        Citation ID <code style={styles.code}>{resource.citationId}</code>
      </p>
      {safeUrl ? <ExternalLink href={safeUrl}>Open external resource</ExternalLink> : <span>External link unavailable.</span>}

      {reviewedMedia ? (
        <ReviewedMedia media={reviewedMedia} sourceUrl={resource.url} title={resource.title} />
      ) : resource.kind === "video" ? (
        <p role="note" style={styles.linkOnlyNote}>
          Link only. Search-discovered or unreviewed video is never embedded.
        </p>
      ) : null}
    </article>
  );
}

function ProResourceConfirmation({ challenge, pending, onCancel, onConfirm }: {
  challenge: PublicProviderAuthorizationChallenge;
  pending: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const titleId = useId();
  return (
    <section role="group" aria-labelledby={titleId} style={styles.proConfirmation}>
      <p style={styles.eyebrow}>One exact provider call</p>
      <h3 id={titleId} style={styles.proTitle}>Confirm Pro resource operation</h3>
      <p style={styles.statusCopy}>
        Run this one bounded <strong>{challenge.operationKind.replaceAll("_", " ")}</strong> operation with
        {" "}<strong>{challenge.model}</strong>, <strong>{challenge.effort}</strong> effort, in <strong>Pro</strong> mode.
      </p>
      <p style={styles.quietCopy}>
        Confirmation applies only to job {challenge.jobId.slice(0, 8)} and its catalog-owned authorization.
      </p>
      {challenge.possibleDuplicateCost ? (
        <p role="alert" style={styles.failureCopy}>The server reports a possible duplicate provider cost for this exact job.</p>
      ) : null}
      <div style={styles.actionRow}>
        <button type="button" style={styles.textButton} onClick={onCancel} disabled={pending}>Not now</button>
        <button type="button" style={styles.primaryButton} onClick={onConfirm} disabled={pending}>
          {pending ? "Running exact Pro job" : "Confirm exact Pro job"}
        </button>
      </div>
    </section>
  );
}

function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer noopener" style={styles.externalLink}>
      {children} <span aria-hidden="true">{"\u2197"}</span><span style={styles.visuallyHidden}> (opens in a new tab)</span>
    </a>
  );
}

function requestControl(collection: PublicResourceCollection, onRequest: ResourceExplorerProps["onRequest"]): ReactNode {
  if (collection.status === "not_requested") {
    return <button type="button" style={styles.primaryButton} onClick={() => onRequest({ kind: "request_resources" })}>Find grounded resources</button>;
  }
  if (collection.status === "searching" || collection.status === "synthesizing") {
    return <button type="button" style={styles.secondaryButton} onClick={() => onRequest({ kind: "request_resources" })}>Resume interrupted resource operation</button>;
  }
  if (collection.status === "unknown_outcome") {
    return <button type="button" style={styles.secondaryButton} onClick={() => onRequest({ kind: "request_resources" })}>Resume approved retry</button>;
  }
  if (collection.status === "blocked_auth") {
    return <button type="button" style={styles.secondaryButton} onClick={() => onRequest({ kind: "request_resources" })}>Resume after restoring provider key</button>;
  }
  if (["failed", "canceled", "unavailable"].includes(collection.status)) {
    return <button type="button" style={styles.secondaryButton} onClick={() => onRequest({ kind: "request_resources" })}>Try resource search again</button>;
  }
  return null;
}

function statusMessage(collection: PublicResourceCollection, resultCount: number): string {
  switch (collection.status) {
    case "not_requested": return "No resource search has been requested.";
    case "awaiting_confirmation": return "Resource search is waiting for one exact Pro confirmation.";
    case "searching": return "Searching for grounded resources. The lesson remains available while this runs.";
    case "synthesizing": return "Checking citations and preparing a bounded recommendation. The lesson remains available.";
    case "blocked_auth": return "Resource search is blocked until the matching provider key is available in Settings.";
    case "unavailable": return unavailableMessage(collection.unavailableReason);
    case "failed": return "Resource search failed without changing the lesson or evidence state.";
    case "canceled": return "Resource search was canceled. The lesson and evidence state are unchanged.";
    case "unknown_outcome": return "The provider outcome is unknown. No unconfirmed resources are shown. Approve a possible duplicate-cost retry in provider status before resuming it here.";
    case "complete":
      if (resultCount === 0) return "Search complete: zero resources were retained in the bounded citation-grounded collection.";
      if (resultCount < 3) return `Search complete with ${resultCount} citation-grounded ${plural(resultCount, "resource")}. The bounded collection contains fewer than three.`;
      return "Search complete with one recommendation and two citation-grounded alternatives.";
  }
}

function shortStatus(collection: PublicResourceCollection): string {
  switch (collection.status) {
    case "not_requested": return "Not requested";
    case "awaiting_confirmation": return "Confirmation needed";
    case "searching": return "Searching";
    case "synthesizing": return "Checking citations";
    case "blocked_auth": return "Provider key needed";
    case "complete": return "Complete";
    case "unavailable": return "Unavailable";
    case "failed": return "Failed";
    case "canceled": return "Canceled";
    case "unknown_outcome": return "Outcome unknown";
  }
}

function unavailableMessage(reason: PublicResourceCollection["unavailableReason"]): string {
  switch (reason) {
    case "model_unavailable": return "Resources are unavailable because the selected model is not available.";
    case "web_search_unsupported": return "Resources are unavailable because the selected model does not support web search.";
    case "provider_unavailable": return "Resources are unavailable because the provider could not be reached.";
    case null: return "Resources are unavailable. No unconfirmed results are shown.";
  }
}

function availabilityLabel(resource: PublicGroundedResource): string {
  switch (resource.availability) {
    case "available": return "Available when checked";
    case "unavailable": return "Unavailable when checked";
    case "unknown": return "Availability unknown";
  }
}

function captionLabel(status: PublicReviewedMedia["captionStatus"]): string {
  switch (status) {
    case "verified_present": return "Captions reviewed as present";
    case "verified_absent": return "Captions reviewed as absent";
    case "not_applicable": return "Captions not applicable";
    case "unknown": return "Caption availability unknown";
  }
}

function isResourceChallenge(challenge: PublicProviderAuthorizationChallenge | null): challenge is PublicProviderAuthorizationChallenge {
  return challenge !== null && (challenge.operationKind === "resource_search" || challenge.operationKind === "resource_synthesis");
}

function reviewedYoutubeVideoId(media: PublicReviewedMedia): string | null {
  const candidate = media as unknown as {
    reviewStatus?: unknown;
    identity?: { provider?: unknown; videoId?: unknown };
  };
  if (candidate.reviewStatus !== "reviewed" || candidate.identity?.provider !== "youtube") return null;
  return typeof candidate.identity.videoId === "string" && /^[A-Za-z0-9_-]{11}$/.test(candidate.identity.videoId)
    ? candidate.identity.videoId
    : null;
}

function safeHttpsUrl(value: string): string | null {
  try {
    const parsed = new URL(value);
    const hostname = parsed.hostname.toLowerCase();
    if (
      parsed.protocol !== "https:"
      || parsed.username
      || parsed.password
      || (parsed.port && parsed.port !== "443")
      || parsed.hash
      || parsed.toString() !== value
      || hostname === "localhost"
      || hostname.endsWith(".localhost")
      || isIpLiteral(hostname)
    ) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

function isIpLiteral(hostname: string): boolean {
  const unwrapped = hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;
  if (unwrapped.includes(":")) return true;
  const octets = unwrapped.split(".");
  return octets.length === 4 && octets.every((octet) => /^\d{1,3}$/.test(octet) && Number(octet) <= 255);
}

function plural(count: number, noun: string): string {
  return count === 1 ? noun : `${noun}s`;
}

const styles = {
  shell: {
    width: "100%",
    minWidth: 0,
    border: "1px solid var(--line, #b8b1a5)",
    background: "var(--paper, #fffdf7)",
    color: "var(--graphite, #252a28)"
  },
  summary: {
    minHeight: "2.75rem",
    padding: ".7rem clamp(.8rem, 2vw, 1.1rem)",
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: ".8rem",
    cursor: "pointer"
  },
  eyebrow: {
    display: "block",
    color: "var(--blue-deep, #315d74)",
    fontSize: ".68rem",
    fontWeight: 700,
    letterSpacing: ".08em",
    textTransform: "uppercase"
  },
  heading: { display: "block", marginTop: ".1rem", fontSize: "1rem" },
  statusBadge: {
    flex: "0 0 auto",
    padding: ".25rem .45rem",
    border: "1px solid var(--line, #b8b1a5)",
    color: "var(--blue-deep, #315d74)",
    fontSize: ".72rem",
    fontWeight: 700
  },
  body: { display: "grid", gap: ".85rem", padding: "0 clamp(.8rem, 2vw, 1.1rem) 1rem" },
  nonEvidence: {
    margin: 0,
    padding: ".7rem .8rem",
    borderLeft: "3px solid var(--amber, #b87b2a)",
    background: "color-mix(in srgb, var(--amber, #b87b2a) 8%, transparent)",
    lineHeight: 1.45
  },
  statusRegion: { display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: ".7rem" },
  statusCopy: { margin: 0, maxWidth: "62rem", lineHeight: 1.5 },
  quietCopy: { margin: 0, color: "var(--muted, #5e625f)", lineHeight: 1.45 },
  quietInline: { color: "var(--muted, #5e625f)", fontSize: ".74rem" },
  failureCopy: { margin: 0, color: "var(--danger, #8c433b)", lineHeight: 1.45 },
  results: { display: "grid", gap: ".9rem" },
  sectionLabel: { margin: "0 0 .35rem", color: "var(--blue-deep, #315d74)", fontSize: ".72rem", fontWeight: 700, letterSpacing: ".07em", textTransform: "uppercase" },
  alternatives: { borderTop: "1px solid var(--line, #b8b1a5)", paddingTop: ".45rem" },
  alternativesSummary: { minHeight: "2.75rem", display: "flex", alignItems: "center", cursor: "pointer", fontWeight: 700 },
  cardGrid: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 17rem), 1fr))", gap: ".75rem", paddingTop: ".55rem" },
  card: { minWidth: 0, padding: ".85rem", border: "1px solid var(--line, #b8b1a5)", background: "var(--ivory, #fffaf0)" },
  cardTopline: { display: "flex", flexWrap: "wrap", justifyContent: "space-between", gap: ".5rem", color: "var(--muted, #5e625f)", fontSize: ".72rem" },
  kindLabel: { color: "var(--blue-deep, #315d74)", fontWeight: 700, letterSpacing: ".07em", textTransform: "uppercase" },
  cardTitle: { margin: ".55rem 0 .15rem", fontSize: "1.05rem", lineHeight: 1.2, overflowWrap: "anywhere" },
  sourceLabel: { margin: 0, color: "var(--muted, #5e625f)", fontSize: ".78rem" },
  basis: { margin: ".65rem 0", lineHeight: 1.45 },
  citation: { margin: ".55rem 0", fontSize: ".75rem", overflowWrap: "anywhere" },
  code: { fontSize: ".72rem" },
  linkOnlyNote: { margin: ".65rem 0 0", paddingTop: ".55rem", borderTop: "1px solid var(--line, #b8b1a5)", color: "var(--muted, #5e625f)", fontSize: ".78rem" },
  externalLink: { display: "inline-flex", minHeight: "2.75rem", alignItems: "center", color: "var(--blue-deep, #315d74)", fontWeight: 700, overflowWrap: "anywhere" },
  mediaShell: { display: "grid", gap: ".65rem", marginTop: ".75rem", paddingTop: ".75rem", borderTop: "1px solid var(--line, #b8b1a5)" },
  mediaHeader: { display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: ".45rem" },
  reviewedBadge: { padding: ".2rem .4rem", background: "var(--moss, #496a52)", color: "#fff", fontSize: ".68rem", fontWeight: 700, letterSpacing: ".05em", textTransform: "uppercase" },
  classificationNote: { margin: 0, padding: ".55rem .65rem", borderLeft: "3px solid var(--blue-deep, #315d74)", background: "color-mix(in srgb, var(--blue-deep, #315d74) 6%, transparent)", lineHeight: 1.45 },
  playerShell: { minWidth: 0, border: "1px solid var(--line, #b8b1a5)", background: "#111" },
  playerActions: { minHeight: "2.75rem", padding: ".35rem .55rem", display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: ".4rem", background: "var(--paper, #fffdf7)", color: "var(--graphite, #252a28)", fontSize: ".74rem" },
  iframe: { display: "block", width: "100%", aspectRatio: "16 / 9", border: 0, background: "#111" },
  playerFallback: { display: "flex", flexWrap: "wrap", alignItems: "center", gap: ".6rem" },
  semanticAlternative: { padding: ".65rem .75rem", borderLeft: "3px solid var(--moss, #71916f)", background: "color-mix(in srgb, var(--moss, #71916f) 7%, transparent)", lineHeight: 1.45 },
  proConfirmation: { display: "grid", gap: ".6rem", padding: ".8rem", border: "2px solid var(--amber, #b87b2a)", background: "color-mix(in srgb, var(--amber, #b87b2a) 6%, var(--paper, #fffdf7))" },
  proTitle: { margin: 0, fontSize: "1rem" },
  actionRow: { display: "flex", flexWrap: "wrap", justifyContent: "flex-end", gap: ".55rem" },
  primaryButton: { minHeight: "2.75rem", padding: ".6rem .85rem", border: "1px solid var(--graphite, #252a28)", background: "var(--graphite, #252a28)", color: "var(--paper, #fffdf7)", font: "inherit", fontWeight: 700, cursor: "pointer" },
  secondaryButton: { minHeight: "2.75rem", padding: ".6rem .85rem", border: "1px solid var(--blue-deep, #315d74)", background: "transparent", color: "var(--blue-deep, #315d74)", font: "inherit", fontWeight: 700, cursor: "pointer" },
  textButton: { minHeight: "2.75rem", padding: ".55rem .3rem", border: 0, background: "transparent", color: "var(--blue-deep, #315d74)", font: "inherit", fontWeight: 700, textDecoration: "underline", cursor: "pointer" },
  visuallyHidden: { position: "absolute", width: "1px", height: "1px", padding: 0, margin: "-1px", overflow: "hidden", clip: "rect(0, 0, 0, 0)", whiteSpace: "nowrap", border: 0 }
} satisfies Record<string, CSSProperties>;
