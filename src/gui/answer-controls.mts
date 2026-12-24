// Shared line icons and accessible controls for the answer, not business actions.
const shapes = {
  'thumb-up': [
    'M7 10v10H3V10z',
    'M7 10l5-7 1 1c.8.8.9 1.8.7 3L13 10h5.6a2 2 0 0 1 2 2.5l-1.7 6a2 2 0 0 1-1.9 1.5H7'
  ],
  neutral: ['M5 12h14'],
  'thumb-down': [
    'M7 14V4H3v10z',
    'M7 14l5 7 1-1c.8-.8.9-1.8.7-3L13 14h5.6a2 2 0 0 0 2-2.5l-1.7-6a2 2 0 0 0-1.9-1.5H7'
  ],
  undo: ['M9 6 4 11l5 5', 'M4 11h10a5 5 0 0 1 0 10'],
  copy: [
    'M9 8h10a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z',
    'M16 8V4a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h4'
  ],
  download: ['M12 3v12', 'm7 10 5 5 5-5', 'M4 16v4h16v-4'],
  image: ['M4 4h16v16H4z', 'm4 16 5-5 4 4 3-3 3 3', 'M15 8h.01'],
  quote: ['M4 5h16v12H9l-5 4z', 'M8 9h3v4H8z', 'M13 9h3v4h-3z'],
  reuse: ['M20 11a8 8 0 1 1-2.3-5.7L21 8', 'M21 3v5h-5'],
  activity: ['M3 12h4l3-7 4 14 3-7h4'],
  sources: ['M4 5h6l2 2h8v13H4z', 'M8 11h8', 'M8 15h6'],
  usage: ['M4 20V12', 'M10 20V5', 'M16 20V9', 'M21 20H3'],
  success: ['M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z', 'm8 12 3 3 5-6'],
  info: ['M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z', 'M12 11v5', 'M12 8h.01'],
  chevron: ['m9 6 6 6-6 6']
} as const;
export type AnswerIcon = keyof typeof shapes;

export function answerIcon(doc: Document, name: AnswerIcon) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = doc.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.75');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  for (const data of shapes[name]) {
    const path = doc.createElementNS(ns, 'path');
    path.setAttribute('d', data);
    svg.append(path);
  }
  return svg;
}

export function answerControl<T extends HTMLElement>(
  control: T,
  icon: AnswerIcon,
  label: string,
  hint = label,
  visibleLabel = false
): T {
  control.classList.add('answer-icon-control');
  if (!visibleLabel) control.classList.add('answer-icon-only');
  control.setAttribute('aria-label', label);
  control.title = hint;
  control.dataset.answerTooltip = hint;
  const doc = control.ownerDocument;
  const name = doc.createElement('span');
  name.textContent = label;
  if (!visibleLabel) name.className = 'visually-hidden';
  control.replaceChildren(answerIcon(doc, icon), name);
  if (control.tagName === 'SUMMARY') {
    const chevron = answerIcon(doc, 'chevron');
    chevron.setAttribute('class', 'answer-disclosure-chevron');
    control.append(chevron);
  }
  return control;
}
