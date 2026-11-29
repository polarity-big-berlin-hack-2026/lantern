/**
 * Pure, immutable state machine for navigating any EmergencyPlanCard decision tree.
 * Tracks both node history and chosen option labels so Option B's Progressive Step
 * Timeline can render collapsed green checkmarks above the active step card.
 */

import type { DecisionNode, EmergencyPlanCard } from "../types/contracts";

export interface CompletedTreeStep {
  nodeId: string;
  chosenLabel: string;
}

export interface TreeSession {
  card: EmergencyPlanCard;
  currentNodeId: string;
  history: string[];
  completedSteps: CompletedTreeStep[];
  startedAt: number;
}

export function createTreeSession(card: EmergencyPlanCard): TreeSession {
  const rootId = card.decision_tree.root_node_id;
  if (!card.decision_tree.nodes[rootId]) {
    throw new Error(
      `Card '${card.card_id}' is missing root_node_id '${rootId}'`
    );
  }
  return {
    card,
    currentNodeId: rootId,
    history: [rootId],
    completedSteps: [],
    startedAt: Date.now(),
  };
}

export function getCurrentNode(session: TreeSession): DecisionNode {
  const node = session.card.decision_tree.nodes[session.currentNodeId];
  if (!node) {
    return session.card.decision_tree.nodes[
      session.card.decision_tree.root_node_id
    ];
  }
  return node;
}

export function selectOption(
  session: TreeSession,
  nextNodeId: string,
  chosenLabel?: string
): TreeSession {
  if (!session.card.decision_tree.nodes[nextNodeId]) {
    return session;
  }
  const current = getCurrentNode(session);
  const resolvedLabel =
    chosenLabel ??
    current.options?.find((o) => o.next_node_id === nextNodeId)?.label ??
    "Next";

  return {
    ...session,
    currentNodeId: nextNodeId,
    history: [...session.history, nextNodeId],
    completedSteps: [
      ...session.completedSteps,
      { nodeId: session.currentNodeId, chosenLabel: resolvedLabel },
    ],
  };
}

export function canGoBack(session: TreeSession): boolean {
  return session.history.length > 1;
}

export function goBack(session: TreeSession): TreeSession {
  if (!canGoBack(session)) return session;
  const nextHistory = session.history.slice(0, -1);
  return {
    ...session,
    currentNodeId: nextHistory[nextHistory.length - 1],
    history: nextHistory,
    completedSteps: session.completedSteps.slice(0, -1),
  };
}

export function jumpToHistoryIndex(
  session: TreeSession,
  index: number
): TreeSession {
  if (index < 0 || index >= session.history.length - 1) return session;
  const nextHistory = session.history.slice(0, index + 1);
  return {
    ...session,
    currentNodeId: nextHistory[nextHistory.length - 1],
    history: nextHistory,
    completedSteps: session.completedSteps.slice(0, index),
  };
}

export function restartTree(session: TreeSession): TreeSession {
  return createTreeSession(session.card);
}

export function isTerminalNode(session: TreeSession): boolean {
  const node = getCurrentNode(session);
  return (
    node.type === "terminal" || !node.options || node.options.length === 0
  );
}

export function shouldPromptEmergencyCall(session: TreeSession): boolean {
  const node = getCurrentNode(session);
  return Boolean(
    session.card.call_emergency_immediately || node.call_emergency_prompt
  );
}

/**
 * Strict per-step emergency call check for inline UI prompts.
 * Avoids blanket card-level emergency banners on assessment or aftercare steps.
 */
export function isStepEmergencyCallRecommended(session: TreeSession): boolean {
  return Boolean(getCurrentNode(session).call_emergency_prompt);
}

export function getStepNumber(session: TreeSession): number {
  return session.history.length;
}
