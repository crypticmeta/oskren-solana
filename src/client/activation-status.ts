export function activationStatusCopy(
  request: {
    status: string;
    activation?: { status: string; error?: string | null };
  },
  runtimeStatus?: string,
) {
  if (request.activation?.status === "activated")
    switch (runtimeStatus) {
      case "completed":
        return {
          title: "Completed",
          detail:
            "The strategy finished. Its result is saved in Plans and Activity.",
        };
      case "paused":
        return {
          title: "Paused",
          detail:
            "Monitoring is paused. Resume it from Plans when you are ready.",
        };
      case "stopped":
      case "expired":
      case "failed":
        return {
          title: "Monitoring stopped",
          detail: "Review the strategy and any remaining funds in Plans.",
        };
      default:
        return {
          title: "Monitoring started",
          detail: "Your strategy runs on the server. You can close the app.",
        };
    }
  if (request.activation?.status === "cancelled")
    return {
      title: "Activation cancelled",
      detail:
        "Monitoring will not start. Previously submitted funding may still confirm; check Details & manage funds.",
    };
  if (request.activation?.error)
    return {
      title: "Activation needs attention",
      detail: request.activation.error,
    };
  if (request.status === "failed")
    return {
      title: "Funding failed",
      detail:
        "Monitoring has not started. Review the result before retrying Activate.",
    };
  return {
    title: ["submitted", "outcome_unknown"].includes(request.status)
      ? "Confirming funding"
      : request.status === "confirmed"
        ? "Checking allocation"
        : "Waiting for wallet approval",
    detail:
      "Monitoring has not started yet. Funding and activation status are saved here.",
  };
}
