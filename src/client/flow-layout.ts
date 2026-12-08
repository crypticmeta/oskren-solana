export interface FlowBlockPosition {
  x: number;
  y: number;
}

export interface FlowLayoutBlock {
  id?: string;
  position?: FlowBlockPosition;
  width?: number;
  height?: number;
}

// New block defaults are short. Existing cards use measured dimensions when
// available, so long token labels cannot hide behind a newly added block.
const NEW_BLOCK_SIZE = { width: 220, height: 144 };
const BLOCK_GAP = { x: 36, y: 28 };
const ROW_STEP = 172;
const MAX_COORDINATE = 100_000;

/** New blocks must not hide existing conditions or make their connections look like action chains. */
export function findOpenFlowPosition(
  nodes: readonly FlowLayoutBlock[],
  preferred: FlowBlockPosition,
): FlowBlockPosition | null {
  if (!Number.isFinite(preferred.x) || !Number.isFinite(preferred.y))
    return null;
  const origin = {
    x: Math.max(-MAX_COORDINATE, Math.min(MAX_COORDINATE, preferred.x)),
    y: Math.max(-MAX_COORDINATE, Math.min(MAX_COORDINATE, preferred.y)),
  };
  const blocks = nodes.map((node, index) => ({
    position: node.position || { x: index * 260, y: 0 },
    width:
      Number.isFinite(node.width) && node.width! > 0
        ? node.width!
        : NEW_BLOCK_SIZE.width,
    height:
      Number.isFinite(node.height) && node.height! > 0
        ? node.height!
        : NEW_BLOCK_SIZE.height,
  }));
  const rowsBelow = Math.floor((MAX_COORDINATE - origin.y) / ROW_STEP);
  const rowsAbove = Math.floor((origin.y + MAX_COORDINATE) / ROW_STEP);
  // Search the bounded canvas column, below first and then above. A measured
  // tall card can occupy several rows; the scan is still at most 1,163 slots.
  for (let row = 0; row <= rowsBelow + rowsAbove; row++) {
    const candidate = {
      x: origin.x,
      y:
        row <= rowsBelow
          ? origin.y + row * ROW_STEP
          : origin.y - (row - rowsBelow) * ROW_STEP,
    };
    if (candidate.y < -MAX_COORDINATE) continue;
    const occupied = blocks.some(
      (block) =>
        candidate.x < block.position.x + block.width + BLOCK_GAP.x &&
        candidate.x + NEW_BLOCK_SIZE.width + BLOCK_GAP.x > block.position.x &&
        candidate.y < block.position.y + block.height + BLOCK_GAP.y &&
        candidate.y + NEW_BLOCK_SIZE.height + BLOCK_GAP.y > block.position.y,
    );
    if (!occupied) return candidate;
  }
  return null;
}
