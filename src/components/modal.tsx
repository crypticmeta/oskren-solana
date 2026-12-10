"use client";

import { useEffect, useId, useLayoutEffect, useRef } from "react";
import { X } from "lucide-react";

export function Modal({
  title,
  children,
  onClose,
  error,
  preventClose = false,
  className,
  focusKey,
  focusHeading = false,
  animateSize = false,
  fallbackFocusSelector,
  initialFocusSelector,
}: {
  title: string;
  children: React.ReactNode;
  onClose: () => void | false;
  error?: string;
  preventClose?: boolean;
  className?: string;
  focusKey?: string;
  focusHeading?: boolean;
  animateSize?: boolean;
  fallbackFocusSelector?: string;
  initialFocusSelector?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  const previousHeight = useRef<number | null>(null);
  const sizeAnimation = useRef<Animation | null>(null);
  useEffect(() => {
    const dialog = ref.current;
    const trigger = document.activeElement;
    dialog?.showModal();
    previousHeight.current = dialog?.getBoundingClientRect().height || null;
    const observer =
      animateSize && dialog
        ? new ResizeObserver(() => {
            // Search, expanded wallets and copy recovery can resize without a phase
            // change. Remember their natural size without observing our animation.
            if (sizeAnimation.current?.playState !== "running")
              previousHeight.current = dialog.getBoundingClientRect().height;
          })
        : null;
    if (dialog) observer?.observe(dialog);
    if (focusHeading) heading.current?.focus({ preventScroll: true });
    else if (initialFocusSelector)
      dialog
        ?.querySelector<HTMLElement>(initialFocusSelector)
        ?.focus({ preventScroll: true });
    return () => {
      dialog?.close();
      observer?.disconnect();
      sizeAnimation.current?.cancel();
      if (
        trigger instanceof HTMLElement &&
        trigger.isConnected &&
        trigger.getClientRects().length > 0 &&
        trigger !== document.body
      )
        trigger.focus({ preventScroll: true });
      else if (fallbackFocusSelector)
        document
          .querySelector<HTMLElement>(fallbackFocusSelector)
          ?.focus({ preventScroll: true });
    };
  }, []);
  useLayoutEffect(() => {
    // A wallet choice/retry may unmount the focused button. Keep the new task
    // in the reading order without remounting or closing the native dialog.
    const dialog = ref.current;
    if (dialog?.open && animateSize) {
      const before =
        sizeAnimation.current?.playState === "running"
          ? dialog.getBoundingClientRect().height
          : previousHeight.current;
      sizeAnimation.current?.cancel();
      const after = dialog.getBoundingClientRect().height;
      previousHeight.current = after;
      if (
        before &&
        Math.abs(before - after) > 1 &&
        !window.matchMedia("(prefers-reduced-motion: reduce)").matches
      ) {
        sizeAnimation.current = dialog.animate(
          [{ height: `${before}px` }, { height: `${after}px` }],
          { duration: 180, easing: "cubic-bezier(.2,.8,.2,1)" },
        );
      }
    }
    if (focusHeading && dialog?.open)
      heading.current?.focus({ preventScroll: true });
  }, [focusKey, focusHeading, animateSize]);
  return (
    <dialog
      ref={ref}
      className={className ? `modal ${className}` : "modal"}
      aria-labelledby={titleId}
      onCancel={(event) => {
        // Escape belongs to the topmost dialog, including nested token selection.
        event.stopPropagation();
        if (preventClose) event.preventDefault();
        else if (onClose() === false) event.preventDefault();
      }}
      onClick={(event) => {
        if (preventClose || event.target !== event.currentTarget) return;
        const bounds = event.currentTarget.getBoundingClientRect();
        // Dialog padding is part of the card; only the actual backdrop dismisses it.
        if (
          event.clientX < bounds.left ||
          event.clientX > bounds.right ||
          event.clientY < bounds.top ||
          event.clientY > bounds.bottom
        )
          onClose();
      }}
    >
      <div className="modal-header">
        <h2 id={titleId} ref={heading} tabIndex={focusHeading ? -1 : undefined}>
          {title}
        </h2>
        <button
          type="button"
          className="icon-button"
          disabled={preventClose}
          onClick={onClose}
          aria-label="Close dialog"
        >
          <X size={20} />
        </button>
      </div>
      {children}
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </dialog>
  );
}
