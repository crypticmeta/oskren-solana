"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Background,
  BackgroundVariant,
  Controls,
  ControlButton,
  Handle,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  getViewportForBounds,
  useNodesState,
  useNodesInitialized,
  useUpdateNodeInternals,
  useReactFlow,
  type Node,
  type NodeProps,
  type Connection,
  type Edge,
  type OnNodesChange,
} from "@xyflow/react";
import {
  ArrowDownLeft,
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  Grip,
  List,
  Maximize,
  Plus,
  Radio,
  Tag,
  Workflow,
  Undo2,
} from "lucide-react";
import { canConnectFlow, type FlowGraph, type FlowNode } from "@/core/flow";
import type { FlowLayoutBlock } from "@/client/flow-layout";

export type CanvasSnapshot = FlowGraph;
export interface BlockSummary {
  title: string;
  value: string;
  detail?: string;
  symbol?: string;
  imageUrl?: string;
}
export interface VisualCanvasProps {
  flow: FlowGraph;
  summaries: Record<string, BlockSummary>;
  selected: string | null;
  onSelect: (id: string) => void;
  onEdit: (id: string) => void;
  onChange: (graph: FlowGraph) => void;
  onAdd: (
    kind: FlowNode["type"],
    position?: { x: number; y: number },
    layout?: readonly FlowLayoutBlock[],
  ) => void;
  onRemove: (ids: string[]) => void;
  onUndo: () => void;
  canUndo: boolean;
  readOnly?: boolean;
}
const blockGroups: { label: string; kinds: FlowNode["type"][] }[] = [
  { label: "Signal / data", kinds: ["signal"] },
  { label: "Conditions", kinds: ["condition", "and", "or", "not"] },
  { label: "Actions", kinds: ["buy", "sell"] },
];
const blockKinds = blockGroups.flatMap((group) => group.kinds);
const labels = {
  signal: "Signal",
  condition: "Price condition",
  and: "AND",
  or: "OR",
  not: "NOT",
  buy: "Buy",
  sell: "Sell",
};
const icons = {
  signal: Radio,
  condition: Tag,
  buy: ArrowDownLeft,
  sell: ArrowUpRight,
};
type BlockData = Record<string, unknown> &
  BlockSummary & {
    kind: FlowNode["type"];
    vertical: boolean;
    edit: () => void;
    readOnly?: boolean;
  };
type CanvasNode = Node<BlockData, "block">;

function FlowValue({
  data,
  compact = false,
}: {
  data: BlockData;
  compact?: boolean;
}) {
  const [failedImage, setFailedImage] = useState("");
  return (
    <button
      type="button"
      className="flow-value nodrag nopan"
      onClick={data.edit}
      aria-label={`Edit ${labels[data.kind]}: ${data.value}`}
      aria-haspopup="dialog"
      disabled={data.readOnly}
    >
      {data.symbol && (
        <span className="flow-token">
          {data.imageUrl && failedImage !== data.imageUrl ? (
            <img
              src={data.imageUrl}
              alt=""
              width="32"
              height="32"
              referrerPolicy="no-referrer"
              onError={() => setFailedImage(data.imageUrl!)}
            />
          ) : (
            data.symbol.charAt(0)
          )}
        </span>
      )}
      <span>
        <strong>{data.value}</strong>
        {data.detail && <small>{data.detail}</small>}
      </span>
      {compact && <ChevronRight size={18} aria-hidden="true" />}
    </button>
  );
}

/** A readable editing view of the same graph, without changing saved positions. */
export function FlowBlockList({
  flow,
  summaries,
  selected,
  onEdit,
  readOnly = false,
}: Pick<
  VisualCanvasProps,
  "flow" | "summaries" | "selected" | "onEdit" | "readOnly"
>) {
  const ordered = arrangeFlow(flow, true).nodes.sort(
    (a, b) => a.position!.y - b.position!.y || a.position!.x - b.position!.x,
  );
  if (!ordered.length)
    return (
      <div className="flow-list-empty">
        <h2>Your rule</h2>
        <p>Add a Signal, then connect conditions and actions.</p>
      </div>
    );
  return (
    <ol className="flow-block-list" aria-label="Rule blocks">
      {ordered.map((node) => {
        const Icon =
          node.type in icons ? icons[node.type as keyof typeof icons] : null;
        const parents = flow.edges
          .filter((edge) => edge.target === node.id)
          .map((edge) => summaries[edge.source]?.value || "Block");
        return (
          <li
            key={node.id}
            className={`flow-card flow-card-${node.type}${selected === node.id ? " is-selected" : ""}`}
          >
            <div className="flow-card-header">
              {Icon && <Icon size={16} aria-hidden="true" />}
              <span>{labels[node.type]}</span>
            </div>
            <FlowValue
              compact
              data={{
                ...summaries[node.id],
                kind: node.type,
                vertical: true,
                readOnly,
                edit: () => onEdit(node.id),
              }}
            />
            {node.type !== "signal" && (
              <p className="flow-list-connection">
                {parents.length
                  ? `From: ${parents.join(" + ")}`
                  : "Choose a connection in block settings."}
              </p>
            )}
          </li>
        );
      })}
    </ol>
  );
}

function RuleBlock({ id, data, selected }: NodeProps<CanvasNode>) {
  const updateNodeInternals = useUpdateNodeInternals();
  useEffect(() => {
    updateNodeInternals(id);
  }, [id, data.vertical, updateNodeInternals]);
  const Icon =
    data.kind in icons ? icons[data.kind as keyof typeof icons] : null;
  const action = data.kind === "buy" || data.kind === "sell";
  return (
    <article
      className={`flow-card flow-card-${data.kind}${selected ? " is-selected" : ""}`}
    >
      {data.kind !== "signal" && (
        <Handle
          type="target"
          position={data.vertical ? Position.Top : Position.Left}
          aria-label={`${labels[data.kind]} input port`}
        />
      )}
      <div className="flow-card-header">
        <Grip size={13} className="flow-grip" aria-hidden="true" />
        {Icon && <Icon size={16} aria-hidden="true" />}
        <span>{labels[data.kind]}</span>
      </div>
      <FlowValue data={data} />
      {!action && (
        <Handle
          type="source"
          position={data.vertical ? Position.Bottom : Position.Right}
          aria-label={`${labels[data.kind]} output port`}
        />
      )}
    </article>
  );
}
const nodeTypes = { block: RuleBlock };

/** A layout aid only: connections and block settings remain the executable graph. */
export function arrangeFlow(flow: FlowGraph, vertical = false): FlowGraph {
  const ranks = new Map<string, number>();
  const rank = (id: string, path = new Set<string>()): number => {
    if (ranks.has(id)) return ranks.get(id)!;
    if (path.has(id)) return 0;
    const next = new Set(path).add(id);
    const parents = flow.edges.filter((edge) => edge.target === id);
    const value = parents.length
      ? Math.max(...parents.map((edge) => rank(edge.source, next))) + 1
      : 0;
    ranks.set(id, value);
    return value;
  };
  flow.nodes.forEach((node) => rank(node.id));
  const levels = new Map<number, FlowNode[]>();
  flow.nodes.forEach((node) => {
    const depth = ranks.get(node.id)!;
    levels.set(depth, [...(levels.get(depth) || []), node]);
  });
  return {
    ...flow,
    nodes: flow.nodes.map((node) => {
      const depth = ranks.get(node.id)!;
      const group = levels.get(depth)!;
      const index = group.findIndex((item) => item.id === node.id);
      return {
        ...node,
        position: vertical
          ? { x: index * 256, y: depth * 172 }
          : { x: depth * 292, y: index * 164 },
      };
    }),
  };
}

function CanvasEditor({
  flow,
  summaries,
  selected,
  onSelect,
  onEdit,
  onChange,
  onAdd,
  onRemove,
  onUndo,
  canUndo,
  readOnly = false,
}: VisualCanvasProps) {
  const editor = useRef<HTMLElement>(null);
  const region = useRef<HTMLDivElement>(null);
  const addMenu = useRef<HTMLDivElement>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [vertical, setVertical] = useState(() => window.innerWidth <= 760);
  const [mobileMap, setMobileMap] = useState(false);
  const showBlocks = vertical && !mobileMap;
  useEffect(() => {
    if (readOnly) setAddOpen(false);
  }, [readOnly]);
  const [colorMode, setColorMode] = useState<"light" | "dark">(() =>
    document.documentElement.dataset.theme === "dark" ? "dark" : "light",
  );
  const [notice, setNotice] = useState("");
  const [nodes, setNodes, applyNodesChange] = useNodesState<CanvasNode>([]);
  const [edges, setEdges, applyEdgesChange] = useEdgesState<Edge>(flow.edges);
  useEffect(() => {
    setEdges((current) =>
      flow.edges.map((edge) => ({
        ...edge,
        selected:
          current.find((item) => item.id === edge.id)?.selected || false,
      })),
    );
  }, [flow.edges, setEdges]);
  const initialized = useNodesInitialized();
  const api = useReactFlow<CanvasNode>();
  const addBlock = (
    kind: FlowNode["type"],
    position?: { x: number; y: number },
  ) => {
    if (readOnly) return;
    onAdd(
      kind,
      position,
      api.getNodes().map((node) => ({
        id: node.id,
        position: node.position,
        width: node.measured?.width,
        height: node.measured?.height,
      })),
    );
  };
  const fitFrame = useRef<number | undefined>(undefined);
  const fit = useCallback(
    (animate = false) => {
      const element = region.current;
      const current = api.getNodes();
      if (
        !element ||
        !current.length ||
        element.clientWidth <= 0 ||
        element.clientHeight <= 0
      )
        return;
      const bounds = api.getNodesBounds(current);
      if (bounds.width <= 0 || bounds.height <= 0) return;
      const view = getViewportForBounds(
        bounds,
        element.clientWidth,
        element.clientHeight,
        0.35,
        1,
        { top: 28, right: 28, bottom: 64, left: 28 },
      );
      const reduced = window.matchMedia(
        "(prefers-reduced-motion: reduce)",
      ).matches;
      void api.setViewport(view, { duration: animate && !reduced ? 180 : 0 });
    },
    [api],
  );
  const queueFit = useCallback(() => {
    if (fitFrame.current !== undefined) cancelAnimationFrame(fitFrame.current);
    fitFrame.current = requestAnimationFrame(() => {
      fitFrame.current = requestAnimationFrame(() => fit());
    });
  }, [fit]);
  useEffect(
    () => () => {
      if (fitFrame.current !== undefined)
        cancelAnimationFrame(fitFrame.current);
    },
    [],
  );
  useEffect(() => {
    setNodes((current) =>
      flow.nodes.map((node, index) => ({
        ...current.find((item) => item.id === node.id),
        id: node.id,
        type: "block",
        selected: node.id === selected,
        position: node.position || { x: index * 260, y: 0 },
        data: {
          ...summaries[node.id],
          kind: node.type,
          vertical,
          readOnly,
          edit: () => onEdit(node.id),
        },
        ariaLabel: `${labels[node.type]}: ${summaries[node.id]?.value || labels[node.type]}. Press Tab to edit.`,
      })),
    );
  }, [flow.nodes, summaries, selected, vertical, readOnly, onEdit, setNodes]);
  useEffect(() => {
    if (initialized) queueFit();
  }, [initialized, flow.nodes.length, showBlocks, queueFit]);
  useEffect(() => {
    const observer = new ResizeObserver(() => {
      const width = editor.current?.clientWidth || 900;
      setVertical(width < 600);
      queueFit();
    });
    if (editor.current) observer.observe(editor.current);
    const theme = new MutationObserver(() =>
      setColorMode(
        document.documentElement.dataset.theme === "dark" ? "dark" : "light",
      ),
    );
    theme.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    return () => {
      observer.disconnect();
      theme.disconnect();
    };
  }, [queueFit]);
  useEffect(() => {
    if (!addOpen) return;
    const outside = (event: PointerEvent) => {
      if (
        event.target instanceof globalThis.Node &&
        !addMenu.current?.contains(event.target)
      )
        setAddOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setAddOpen(false);
        addMenu.current?.querySelector<HTMLButtonElement>("button")?.focus();
      }
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [addOpen]);
  const displayEdges = useMemo(() => {
    const kinds = new Map(flow.nodes.map((node) => [node.id, node.type]));
    return edges.map((edge) => {
      const target = kinds.get(edge.target);
      const source = kinds.get(edge.source);
      const highlighted =
        edge.selected || edge.source === selected || edge.target === selected;
      return {
        ...edge,
        ariaLabel: `${summaries[edge.source]?.title || "Block"}: ${summaries[edge.source]?.value || ""} to ${summaries[edge.target]?.title || "block"}: ${summaries[edge.target]?.value || ""}`,
        type: "default",
        style: {
          stroke:
            target === "sell"
              ? "var(--trade-sell-line)"
              : target === "buy"
                ? "var(--trade-buy-line)"
                : source === "signal"
                  ? "var(--flow-signal)"
                  : "var(--flow-condition)",
          strokeWidth: highlighted ? 3.5 : 2.5,
        },
      };
    });
  }, [edges, flow.nodes, selected, summaries]);
  const changed: OnNodesChange<CanvasNode> = useCallback(
    (changes) => {
      applyNodesChange(changes);
      if (readOnly) return;
      const positions = changes
        .getByType("position")
        .filter((change) => change.position);
      if (positions.length)
        onChange({
          ...flow,
          nodes: flow.nodes.map((node) => {
            const change = positions.find((change) => change.id === node.id);
            return change?.position
              ? { ...node, position: change.position }
              : node;
          }),
        });
      const picked = changes
        .getByType("select")
        .find((change) => change.selected);
      if (picked) onSelect(picked.id);
    },
    [applyNodesChange, flow, readOnly, onChange, onSelect],
  );
  const connect = (connection: Connection) => {
    if (readOnly) return;
    if (
      !canConnectFlow(
        connection.source,
        connection.target,
        flow.nodes,
        flow.edges,
      )
    ) {
      setNotice(
        "That connection is not valid. Conditions take a Signal; logic and actions take conditions or logic.",
      );
      return;
    }
    onChange({
      ...flow,
      edges: [
        ...flow.edges,
        {
          id: crypto.randomUUID(),
          source: connection.source!,
          target: connection.target!,
        },
      ],
    });
    setNotice("Connected.");
  };
  return (
    <section
      ref={editor}
      className="visual-editor freeform-editor"
      aria-label="Visual rule editor"
      aria-busy={readOnly || undefined}
      data-read-only={readOnly || undefined}
    >
      <div className="flow-toolbar">
        <div className="flow-add-menu" ref={addMenu}>
          <button
            type="button"
            className="secondary add-block-trigger"
            onClick={() => setAddOpen((value) => !value)}
            aria-expanded={addOpen}
            aria-controls="flow-add-panel"
            disabled={readOnly}
          >
            <Plus size={17} aria-hidden="true" />
            Add block
            <ChevronDown size={15} aria-hidden="true" />
          </button>
          {addOpen && (
            <div
              className="flow-add-panel"
              id="flow-add-panel"
              aria-label="Block library"
            >
              {blockGroups.map((group) => (
                <div
                  key={group.label}
                  role="group"
                  aria-label={group.label}
                  className="flow-library-group"
                >
                  <span className="flow-library-heading">{group.label}</span>
                  {group.kinds.map((kind) => (
                    <button
                      type="button"
                      key={kind}
                      className={`palette-block palette-${kind}`}
                      disabled={readOnly}
                      draggable={!readOnly}
                      onDragStart={(event) => {
                        event.dataTransfer.setData(
                          "application/oskren-flow-block",
                          kind,
                        );
                        event.dataTransfer.effectAllowed = "copy";
                      }}
                      onClick={() => {
                        addBlock(kind);
                        setAddOpen(false);
                      }}
                    >
                      <span>{labels[kind]}</span>
                      <Plus size={15} aria-hidden="true" />
                    </button>
                  ))}
                </div>
              ))}
            </div>
          )}
        </div>
        <div className="flow-toolbar-actions">
          {vertical && (
            <button
              type="button"
              className="secondary flow-view-toggle"
              onClick={() => setMobileMap((value) => !value)}
              aria-label={showBlocks ? "Show rule map" : "Show readable blocks"}
            >
              {showBlocks ? (
                <Workflow size={18} aria-hidden="true" />
              ) : (
                <List size={18} aria-hidden="true" />
              )}
              {showBlocks ? "Map" : "Blocks"}
            </button>
          )}
          {canUndo && (
            <button
              type="button"
              className="secondary icon-tool"
              onClick={onUndo}
              aria-label="Undo removal"
              disabled={readOnly}
              title="Undo removal"
            >
              <Undo2 size={17} aria-hidden="true" />
            </button>
          )}
          {!showBlocks && (
            <button
              type="button"
              className="secondary icon-tool"
              onClick={() => {
                onChange(arrangeFlow(flow, vertical));
                queueFit();
              }}
              aria-label="Arrange blocks"
              disabled={readOnly}
              title="Arrange blocks"
            >
              <Workflow size={18} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
      <div className="flow-workspace">
        <div hidden={!showBlocks}>
          <FlowBlockList
            flow={flow}
            summaries={summaries}
            selected={selected}
            readOnly={readOnly}
            onEdit={(id) => {
              onSelect(id);
              onEdit(id);
            }}
          />
        </div>
        <div
          className="flow-region"
          hidden={showBlocks}
          ref={region}
          onDragOver={(event) => {
            event.preventDefault();
            event.dataTransfer.dropEffect = "copy";
          }}
          onDrop={(event) => {
            event.preventDefault();
            if (readOnly) return;
            const kind = event.dataTransfer.getData(
              "application/oskren-flow-block",
            ) as FlowNode["type"];
            if (blockKinds.includes(kind)) {
              addBlock(
                kind,
                api.screenToFlowPosition({
                  x: event.clientX,
                  y: event.clientY,
                }),
              );
              setAddOpen(false);
            }
          }}
        >
          <ReactFlow<CanvasNode>
            nodes={nodes}
            edges={displayEdges}
            nodeTypes={nodeTypes}
            onNodesChange={changed}
            onEdgesChange={(changes) => {
              if (readOnly) return;
              applyEdgesChange(changes);
              const removed = new Set(
                changes.getByType("remove").map((change) => change.id),
              );
              if (removed.size)
                onChange({
                  ...flow,
                  edges: flow.edges.filter((edge) => !removed.has(edge.id)),
                });
            }}
            onConnect={connect}
            isValidConnection={(connection) =>
              canConnectFlow(
                connection.source,
                connection.target,
                flow.nodes,
                flow.edges,
              )
            }
            onNodeClick={(_, node) => {
              if (readOnly) return;
              onSelect(node.id);
              onEdit(node.id);
            }}
            onNodesDelete={(removed) =>
              !readOnly && onRemove(removed.map((node) => node.id))
            }
            nodesDraggable={!readOnly}
            nodesConnectable={!readOnly}
            nodesFocusable={!readOnly}
            edgesFocusable={!readOnly}
            elementsSelectable={!readOnly}
            fitView
            minZoom={0.35}
            maxZoom={1.5}
            snapToGrid
            snapGrid={[16, 16]}
            forceColorMode={colorMode}
            preventScrolling={false}
            deleteKeyCode={
              showBlocks || readOnly ? null : ["Backspace", "Delete"]
            }
            ariaLabelConfig={{
              "node.a11yDescription.default":
                "Use arrow keys to move. Tab to edit. Connections can also be edited in block settings.",
            }}
          >
            <Background
              variant={BackgroundVariant.Dots}
              gap={24}
              size={1}
              color="var(--flow-dot)"
            />
            <Controls
              showInteractive={false}
              showFitView={false}
              position="bottom-left"
            >
              <ControlButton
                type="button"
                aria-label="Fit all blocks"
                title="Fit all blocks"
                onClick={() => fit(true)}
              >
                <Maximize size={14} />
              </ControlButton>
            </Controls>
          </ReactFlow>
          {!flow.nodes.length && (
            <div className="canvas-empty">
              <h2>Your canvas</h2>
              <p>Add a Signal, then connect conditions and actions.</p>
            </div>
          )}
        </div>
      </div>
      <p className="sr-only" role="status">
        {notice}
      </p>
    </section>
  );
}
export default function VisualRuleCanvas(props: VisualCanvasProps) {
  return (
    <ReactFlowProvider>
      <CanvasEditor {...props} />
    </ReactFlowProvider>
  );
}
