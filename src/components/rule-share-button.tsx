"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Download, LoaderCircle, Share2 } from "lucide-react";
import { encodeRuleTemplate, type RuleTemplate } from "@/client/rule-templates";
import { Modal } from "./modal";
import { track } from "@/client/analytics";

export function RuleShareButton({
  template,
  disabled = false,
  iconOnly = false,
}: {
  template: RuleTemplate | null;
  disabled?: boolean;
  iconOnly?: boolean;
}) {
  const templateKey = useMemo(
    () => (template ? encodeRuleTemplate(template) : ""),
    [template],
  );
  const [open, setOpen] = useState(false);
  const [copiedKey, setCopiedKey] = useState("");
  const copied = !!templateKey && copiedKey === templateKey;
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [shareUrl, setShareUrl] = useState("");
  const [error, setError] = useState("");
  const [imageState, setImageState] = useState<
    "idle" | "creating" | "saved" | "error"
  >("idle");
  const imageRequest = useRef<AbortController | null>(null);
  useEffect(() => {
    setShareUrl("");
    setError("");
    setImageState("idle");
    setCopiedKey("");
    return () => {
      imageRequest.current?.abort();
      imageRequest.current = null;
      if (copyTimer.current) clearTimeout(copyTimer.current);
    };
  }, [templateKey]);
  async function saveImage() {
    if (!template || imageRequest.current) return;
    const controller = new AbortController();
    imageRequest.current = controller;
    setImageState("creating");
    setError("");
    try {
      const response = await fetch("/api/rules/image", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ template: encodeRuleTemplate(template) }),
        signal: AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(20000),
        ]),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(
          typeof body?.error === "string"
            ? body.error
            : "The image couldn’t be created. Please try again.",
        );
      }
      if (!response.headers.get("content-type")?.startsWith("image/png"))
        throw new Error("The image couldn’t be downloaded. Please try again.");
      const blob = await response.blob();
      if (blob.size === 0)
        throw new Error("The image was empty. Please try again.");
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "oskren-rule.png";
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setImageState("saved");
      track("share_created", {
        source: "rules",
        editor: "visual",
        outcome: "confirmed",
        share_method: "download_image",
      });
    } catch (cause) {
      if (controller.signal.aborted) return;
      setError(
        cause instanceof Error && cause.name !== "TimeoutError"
          ? cause.message
          : "The image took too long to create. Please try again.",
      );
      setImageState("error");
    } finally {
      if (imageRequest.current === controller) imageRequest.current = null;
    }
  }
  async function share() {
    if (!template) return;
    setError("");
    try {
      const url = `${window.location.origin}/rules#rule=${encodeRuleTemplate(template)}`;
      try {
        await navigator.clipboard.writeText(url);
        track("share_created", {
          source: "rules",
          editor: "visual",
          outcome: "confirmed",
          share_method: "copy_link",
        });
        setCopiedKey(templateKey);
        if (copyTimer.current) clearTimeout(copyTimer.current);
        copyTimer.current = setTimeout(() => setCopiedKey(""), 2500);
      } catch {
        setShareUrl(url);
      }
    } catch {
      setError("Complete the rule before creating its share link.");
    }
  }
  return (
    <>
      <button
        type="button"
        className={`secondary rule-share-button${iconOnly ? " icon-only" : ""}`}
        disabled={disabled || !template}
        onClick={() => setOpen(true)}
        title="Share rule settings without wallet details or balances"
      >
        <Share2 size={16} aria-hidden="true" />
        <span className={iconOnly ? "sr-only" : undefined}>Share</span>
      </button>
      {open && (
        <Modal
          title="Share rule"
          onClose={() => setOpen(false)}
          className="rule-share-modal"
          focusHeading
        >
          <div className="rule-share-actions">
            <button
              type="button"
              className="secondary"
              disabled={disabled || !template}
              onClick={() => void share()}
            >
              {copied ? (
                <Check size={16} aria-hidden="true" />
              ) : (
                <Share2 size={16} aria-hidden="true" />
              )}
              {copied ? "Link copied" : "Copy link"}
            </button>
            <button
              type="button"
              className="secondary rule-image-button"
              disabled={disabled || !template || imageState === "creating"}
              aria-busy={imageState === "creating"}
              onClick={() => void saveImage()}
              title="Download a PNG of these rule settings"
            >
              {imageState === "creating" ? (
                <LoaderCircle
                  size={16}
                  className="rule-image-spinner"
                  aria-hidden="true"
                />
              ) : (
                <Download size={16} aria-hidden="true" />
              )}
              {imageState === "creating"
                ? "Creating image…"
                : imageState === "error"
                  ? "Retry image"
                  : "Download image"}
            </button>
          </div>
          <p className="field-help">
            Shares settings. Opens in Demo for review.
          </p>
          {copied && (
            <span className="sr-only" role="status">
              Rule template link copied
            </span>
          )}
          {imageState === "saved" && (
            <span className="sr-only" role="status">
              PNG download started. The image contains shared settings, not an
              active plan.
            </span>
          )}
          {error && (
            <span role="alert" className="field-error rule-share-error">
              {error}
            </span>
          )}
          {shareUrl && (
            <div className="rule-share-fallback">
              <label htmlFor="share-rule-link">Copy rule link</label>
              <input
                id="share-rule-link"
                value={shareUrl}
                readOnly
                onFocus={(event) => event.target.select()}
              />
            </div>
          )}
        </Modal>
      )}
    </>
  );
}
