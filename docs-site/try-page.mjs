import { CASH_FLOOR_MONTHS, cents, money, projectMonthlyBalances } from '../src/finance/cashfloor-core.mjs';

// The address is text, never a link. No network request or clipboard read.
export function mountLocalAddress(doc, writeText) {
  const input = doc.getElementById('workspace-url');
  const button = doc.getElementById('copy-workspace-url');
  const status = doc.getElementById('copy-status');
  if (!input || !button || !status) return;
  button.addEventListener('click', async () => {
    try {
      await writeText(input.value);
      status.textContent = button.dataset.copied;
    } catch {
      input.focus();
      input.select();
      status.textContent = button.dataset.manual;
    }
  });
  button.hidden = false;
}


// A missed deposit never leaves the separate living reserve. Use the same month-end
// ledger as cashfloor and the career-break planner, with independent event streams.
export function calculateHouseholdTrial({ savings, months, expense, reserve }) {
  if (typeof months !== 'string' || !/^(?:0|[1-9]\d?)$/.test(months) || Number(months) > CASH_FLOOR_MONTHS)
    throw new Error('Enter a whole month count from 0 to ' + CASH_FLOOR_MONTHS);
  const duration = Number(months);
  const deposit = cents(savings, 'savings');
  const spending = cents(expense, 'expense');
  const opening = cents(reserve, 'reserve');
  const scenario = amount => [{month:'monthly',status:'assumed',amount}];
  const atEnd = (start, amount) => duration
    ? projectMonthlyBalances(start, scenario(amount))[duration - 1].cash
    : start;
  const balance = atEnd(opening, -spending);
  return {
    missed: money(atEnd(0n, deposit)),
    spent: money(atEnd(0n, spending)),
    remaining: money(balance < 0n ? 0n : balance),
    unfunded: money(balance < 0n ? -balance : 0n)
  };
}

const formatCny = amount => {
  const [whole, minor] = amount.split('.');
  return '¥' + whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (minor === '00' ? '' : '.' + minor);
};

export function mountHouseholdTrial(doc) {
  const panel = doc.getElementById('household-controls');
  if (!panel) return;
  const fields = ['savings','months','expense','reserve'];
  const inputs = fields.map(key => doc.getElementById('household-' + key));
  const outputs = ['missed','spent','remaining','unfunded'];
  const status = doc.getElementById('household-status');
  const reset = doc.getElementById('household-reset');
  const update = () => {
    let invalid = false;
    const values = Object.fromEntries(inputs.map((input, i) => {
      const key = fields[i];
      const value = input.value.trim();
      let valid = true;
      try {
        if (key === 'months') {
          valid = /^(?:0|[1-9]\d?)$/.test(value) && Number(value) <= CASH_FLOOR_MONTHS;
        } else cents(value, key);
      } catch { valid = false; }
      input.setAttribute('aria-invalid', String(!valid));
      invalid ||= !valid;
      return [key, value];
    }));
    if (invalid) {
      for (const output of outputs) doc.getElementById('household-' + output).textContent = '—';
      status.textContent = panel.dataset.invalid;
      return;
    }
    const result = calculateHouseholdTrial(values);
    for (const output of outputs) doc.getElementById('household-' + output).textContent = formatCny(result[output]);
    status.textContent = result.unfunded === '0.00' ? panel.dataset.funded : panel.dataset.shortage;
  };
  const resetValues = () => {
    for (const input of inputs) input.value = input.defaultValue;
    update();
  };
  // Reset browser-restored input values too. No form, URL encoding, persistence or network.
  for (const input of inputs) input.addEventListener('input', update);
  reset.addEventListener('click', resetValues);
  doc.defaultView?.addEventListener('pageshow', event => { if (event.persisted) resetValues(); });
  resetValues();
  doc.getElementById('household-fallback').hidden = true;
  panel.hidden = false;
}

if (typeof document !== 'undefined') {
  mountHouseholdTrial(document);
  mountLocalAddress(document, (value) => navigator.clipboard.writeText(value));
}
