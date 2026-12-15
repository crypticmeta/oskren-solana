import type { AutomationDefinition, AutomationRuntime } from "./automation";
import type { ExecutionBudget } from "./execution-budget";
export interface GraphVaultGroup {
  preparationOnly?: boolean;
  executionBudget?: ExecutionBudget;
  id: string;
  planId: string;
  revision: number;
  status:
    | "awaiting_approval"
    | "confirming"
    | "monitoring"
    | "paused"
    | "completed"
    | "cancelled"
    | "needs_attention";
  error?: string;
  members: {
    strategyId: string;
    actionNodeId: string;
    assetId: string;
    definition: AutomationDefinition;
    runtime: AutomationRuntime;
    revision: number;
    requestId?: string;
    requestStatus?: string;
    vaultAddress?: string;
  }[];
}
export interface GraphFundingTransaction {
  strategyId: string;
  requestId: string;
  transactionBase64: string;
  vaultAddress: string;
  expiresAt?: string;
  summary: {
    operation: string;
    executionBudgetId?: string;
    executionBudgetLamports?: string;
    asset: string;
    inputAmountAtomic: string;
    inputDecimals: number;
    inputSymbol: string;
    slippageBps: number;
  };
}
export interface GraphVaultResponse {
  groups: GraphVaultGroup[];
  group?: GraphVaultGroup;
  transactions?: GraphFundingTransaction[];
}
