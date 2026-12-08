import "./workspace-enhancements.css";

function Bone({ className = "" }: { className?: string }) {
  return <span className={`skeleton-bone ${className}`} />;
}

function TableRows({ count = 4 }: { count?: number }) {
  return (
    <div className="skeleton-table">
      {Array.from({ length: count }, (_, index) => (
        <div className="skeleton-table-row" key={index}>
          <Bone className="skeleton-avatar" />
          <div>
            <Bone className="skeleton-line medium" />
            <Bone className="skeleton-line short" />
          </div>
          <Bone className="skeleton-line medium" />
          <Bone className="skeleton-line short" />
        </div>
      ))}
    </div>
  );
}

export function CanvasSkeleton({ announce = true }: { announce?: boolean }) {
  return (
    <>
      {announce && (
        <span className="sr-only" role="status">
          Loading the rule canvas and settings…
        </span>
      )}
      <div
        className="skeleton-canvas-shell"
        aria-busy={announce ? true : undefined}
      >
        <div aria-hidden="true">
          <div className="skeleton-palette">
            <Bone className="skeleton-mode-choice" />
            <div className="skeleton-toolbar-tools">
              <Bone className="skeleton-tool" />
              <Bone className="skeleton-tool" />
            </div>
          </div>
          <div className="skeleton-editor-grid">
            <div className="skeleton-canvas">
              <div className="skeleton-block-path">
                {[0, 1, 2].map((index) => (
                  <div
                    className={`skeleton-rule-block skeleton-rule-block-${index}`}
                    key={index}
                  >
                    <Bone className="skeleton-line short" />
                    <Bone className="skeleton-line long" />
                    <Bone className="skeleton-field" />
                    <Bone className="skeleton-line medium" />
                  </div>
                ))}
              </div>
              <div className="skeleton-canvas-controls">
                <Bone className="skeleton-button" />
              </div>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}

export function WorkspaceSkeleton({
  view,
}: {
  view: "portfolio" | "rules" | "plans" | "activity";
}) {
  return (
    <>
      <span className="sr-only" role="status">
        Loading your {view === "rules" ? "rule builder" : view}…
      </span>
      <section
        className={`workspace-skeleton skeleton-view-${view}`}
        aria-busy="true"
        aria-label={`Loading ${view === "rules" ? "rule builder" : view}`}
      >
        <div aria-hidden="true">
          <div className="skeleton-page-heading">
            <div>
              <Bone className="skeleton-title" />
              {view !== "rules" && <Bone className="skeleton-line long" />}
            </div>
            {view === "rules" ? (
              <div className="skeleton-heading-actions">
                <Bone className="skeleton-button" />
                <Bone className="skeleton-button" />
              </div>
            ) : (
              <Bone className="skeleton-button" />
            )}
          </div>
          {view === "rules" ? (
            <>
              <CanvasSkeleton announce={false} />
              <div className="skeleton-rule-summary">
                <Bone className="skeleton-line long" />
                <Bone className="skeleton-button" />
              </div>
            </>
          ) : view === "portfolio" ? (
            <>
              <div className="skeleton-overview">
                <div>
                  <Bone className="skeleton-balance" />
                  <Bone className="skeleton-line medium" />
                </div>
                <Bone className="skeleton-line medium" />
                <Bone className="skeleton-line short" />
              </div>
              <div className="skeleton-portfolio-grid">
                <div className="skeleton-panel">
                  <Bone className="skeleton-heading" />
                  <TableRows />
                </div>
              </div>
              <div className="skeleton-baskets">
                <Bone className="skeleton-heading" />
                <div className="skeleton-basket">
                  <Bone className="skeleton-line medium" />
                  <Bone className="skeleton-allocation" />
                  <Bone className="skeleton-line short" />
                </div>
              </div>
            </>
          ) : (
            <>
              {[0, 1].map((index) => (
                <div className="skeleton-panel skeleton-plan" key={index}>
                  <div className="skeleton-plan-header">
                    <Bone className="skeleton-heading" />
                    <Bone className="skeleton-button" />
                  </div>
                  <Bone className="skeleton-line medium" />
                  {view === "activity" ? (
                    <TableRows count={3} />
                  ) : (
                    <div className="skeleton-plan-instruction">
                      <Bone className="skeleton-field" />
                      <Bone className="skeleton-field" />
                    </div>
                  )}
                  <Bone className="skeleton-line long" />
                  <div className="skeleton-plan-actions">
                    <Bone className="skeleton-button" />
                    <Bone className="skeleton-button" />
                  </div>
                </div>
              ))}
              {view === "activity" && (
                <div className="skeleton-panel">
                  <Bone className="skeleton-heading" />
                  <TableRows count={2} />
                </div>
              )}
            </>
          )}
        </div>
      </section>
    </>
  );
}
