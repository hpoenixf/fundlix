import { answerIcon } from './answer-controls.mts';
import type {
  MemoryActionCard,
  ScheduleActionCard,
  WorkspaceActionStatus
} from './workspace-card.mts';

// Shared lightweight visual shell; individual flows supply their own authorized
// controls and interpret their existing readback receipts.
export function createWorkspaceActionCard(
  doc: Document,
  card: MemoryActionCard | ScheduleActionCard,
  view: { label: string; title: string; body?: string; tone?: 'neutral' }
) {
  const panel = doc.createElement('section');
  panel.className = 'workspace-action-card';
  panel.dataset.actionType = card.type;
  if (view.tone) panel.dataset.actionTone = view.tone;
  panel.setAttribute('aria-label', view.label);
  let receipt: HTMLDetailsElement | undefined;
  const heading = doc.createElement('div');
  heading.className = 'workspace-action-heading';
  heading.setAttribute('role', 'status');
  const setState = (status: WorkspaceActionStatus, title: string) => {
    panel.dataset.actionStatus = status;
    // A later uncertain state may never retain a visible success receipt.
    if (receipt && status !== 'succeeded') {
      receipt.open = false;
      receipt.hidden = true;
      receipt.replaceChildren();
    }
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
  // The callers already reconcile server projection with the original
  // legacy receipt. Expose only its verified save identity, never action/call
  // IDs, raw data or a new execution/authorization claim.
  if (card.status === 'succeeded' && card.object.id === card.receipt.id) {
    receipt = doc.createElement('details');
    receipt.className = 'workspace-action-receipt';
    receipt.open = false;
    const summary = doc.createElement('summary');
    const archived = card.type === 'schedule-create' && card.disposition === 'archived';
    summary.textContent = archived ? '原保存回执' : '保存回执';
    const id = doc.createElement('p');
    id.textContent = '对象编号：' + card.receipt.id;
    receipt.append(summary, id);
    const note = doc.createElement('p');
    note.textContent =
      card.type === 'memory-update'
        ? '记忆版本：' + card.receipt.version
        : archived
          ? '仅为原保存记录，不代表当前可用或已执行。'
          : '这是保存记录，不代表已执行或已送达。';
    receipt.append(note);
    panel.append(receipt);
  }
  const controls = doc.createElement('div');
  controls.className = 'workspace-action-controls';
  panel.append(controls);
  return { panel, controls, setState };
}
