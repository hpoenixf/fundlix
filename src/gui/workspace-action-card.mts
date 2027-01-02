import { answerIcon } from './answer-controls.mts';
import type { WorkspaceActionCardHeader, WorkspaceActionStatus } from './workspace-card.mts';

// Shared lightweight visual shell; individual flows supply their own authorized
// controls and interpret their existing readback receipts.
export function createWorkspaceActionCard(
  doc: Document,
  card: WorkspaceActionCardHeader<string, string>,
  view: { label: string; title: string; body?: string; tone?: 'neutral' }
) {
  const panel = doc.createElement('section');
  panel.className = 'workspace-action-card';
  panel.dataset.actionType = card.type;
  if (view.tone) panel.dataset.actionTone = view.tone;
  panel.setAttribute('aria-label', view.label);
  const heading = doc.createElement('div');
  heading.className = 'workspace-action-heading';
  heading.setAttribute('role', 'status');
  const setState = (status: WorkspaceActionStatus, title: string) => {
    panel.dataset.actionStatus = status;
    const label = doc.createElement('strong');
    label.textContent = title;
    heading.replaceChildren(
      answerIcon(doc, status === 'succeeded' && view.tone !== 'neutral' ? 'success' : 'info'),
      label
    );
  };
  setState(card.status, view.title);
  panel.append(heading);
  if (view.body !== undefined) {
    const body = doc.createElement('p');
    body.textContent = view.body;
    panel.append(body);
  }
  const controls = doc.createElement('div');
  controls.className = 'workspace-action-controls';
  panel.append(controls);
  return { panel, controls, setState };
}
