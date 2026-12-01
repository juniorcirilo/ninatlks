import { createFileRoute } from "@tanstack/react-router";
import { AgentContactsPage } from "./novos-clientes";

export const Route = createFileRoute("/_authenticated/agents/sofia")({
  head: () => ({ meta: [{ title: "Sofia — Utalks" }] }),
  component: SofiaPage,
});

const isSofia = (name?: string | null) => /^sofia\b/i.test((name ?? "").trim());

export function SofiaPage() {
  return (
    <AgentContactsPage
      title="Sofia"
      agentName="Sofia"
      matchesAgent={isSofia}
      prefsKey="agent_sofia_comercial"
      allowTruncate={false}
      onlyListMembers
      commercialColumns
    />
  );
}
