import type { ReactNode } from "react";
import "@xyflow/react/style.css";
import "@/components/workspace.css";
import "@/components/oskren.css";
import "@/components/workspace-theme.css";
import { WorkspaceProvider } from "@/client/use-workspace";
import { WorkspaceRouter } from "@/components/workspace-router";

export default function WorkspaceLayout({ children }: { children: ReactNode }) {
  return (
    <WorkspaceProvider>
      <WorkspaceRouter>{children}</WorkspaceRouter>
    </WorkspaceProvider>
  );
}
