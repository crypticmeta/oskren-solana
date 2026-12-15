export const DEFAULT_EXECUTION_BUDGET_LAMPORTS = "1000000";
export interface ExecutionBudget {
  scopeId: string;
  ownerAddress: string;
  executorAddress: string;
  depositedLamports: string;
  spentLamports: string;
  reservedLamports: string;
  refundedLamports: string;
  availableLamports: string;
  spendableLamports: string;
  protectedLamports: string;
}

export interface ExecutionBudgetRequest {
  requestId: string;
  scopeId: string;
  operation: "topup" | "refund";
  status: string;
  signature?: string;
  amountLamports: string;
  feeLamports: string;
  expiresAt: number;
}
