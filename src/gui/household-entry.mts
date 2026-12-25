import type { Facts } from '../household/facts.mts';

type Entry = {
  month: string;
  income: string;
  expense: string;
  interest: string;
  principal: string;
  cash: string;
};

const source = '手工月度摘要';
const reason = '手工月度摘要';
const scopeLimit = '仅记录本月手工汇总，未覆盖全部资产及负债';
// Convert decimal currency text exactly, without a floating-point rounding step.
function amount(value: string, optional = false): number | null {
  const text = value.trim();
  if (!text && optional) return null;
  const match = /^(\d{1,11})(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) throw Error('请填写非负金额，最多两位小数；未知的可选金额留空。');
  const cents = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  if (!Number.isSafeInteger(cents) || cents > 1e12) throw Error('金额超出账本范围。');
  return cents;
}

function previousCompleteMonth(now = new Date()) {
  const previous = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  return previous.getFullYear() + '-' + String(previous.getMonth() + 1).padStart(2, '0');
}
export function monthlyEntry(entry: Entry): Facts {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(entry.month) || entry.month > previousCompleteMonth())
    throw Error('请选择已经结束的月份。进行中的记录可使用完整快照。');
  const from = entry.month + '-01';
  const end = new Date(from + 'T00:00:00Z');
  end.setUTCMonth(end.getUTCMonth() + 1, 0);
  const asOf = end.toISOString().slice(0, 10);
  const payments: Facts['payments'] = [];
  const uncovered = [scopeLimit];
  for (const [kind, label, cents] of [
    ['income', '收入', amount(entry.income)],
    ['expense', '生活支出', amount(entry.expense)],
    ['interest', '贷款利息', amount(entry.interest, true)],
    ['principal', '偿还贷款本金', amount(entry.principal, true)]
  ] as const) {
    if (cents === null) uncovered.push('未填写' + label);
    else
      payments.push({
        id: 'month-' + kind,
        actor: 'household',
        kind,
        cents,
        source,
        date: asOf,
        basis: 'occurred',
        planId: null
      });
  }
  const cash = amount(entry.cash, true);
  if (cash === null) uncovered.push('未填写账外现金');
  return {
    from,
    asOf,
    currency: 'CNY',
    complete: false,
    planVersion: 'month-summary-' + entry.month,
    reason,
    balances:
      cash === null
        ? []
        : [
            {
              id: 'manual-outside-cash',
              actor: 'household',
              source,
              kind: 'cash',
              cents: cash,
              due: null
            }
          ],
    plans: [],
    payments,
    desiredSavingCents: null,
    valuationChange: null,
    assumptions: null,
    objectives: [],
    uncovered
  };
}

// Quick entry is safe for empty ledgers and previous quick entries only. Never
// replace a detailed imported plan, payment history, or other account rows.
export function isMonthlyEntry(value: Facts) {
  return (
    value.reason === reason &&
    value.currency === 'CNY' &&
    value.planVersion === 'month-summary-' + value.asOf.slice(0, 7) &&
    value.uncovered.includes(scopeLimit) &&
    !value.complete &&
    !value.plans.length &&
    !value.objectives.length &&
    !value.assumptions &&
    value.desiredSavingCents === null &&
    value.valuationChange === null &&
    value.balances.every(
      (row) => row.id === 'manual-outside-cash' && row.kind === 'cash' && row.source === source
    ) &&
    value.payments.every(
      (row) =>
        row.id === 'month-' + row.kind &&
        row.source === source &&
        row.actor === 'household' &&
        row.date === value.asOf &&
        row.planId === null
    )
  );
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

export function householdQuickEntry(save: (input: Facts) => void) {
  const form = el('form', undefined, 'wealth-form');
  form.setAttribute('aria-label', '记录月度收支');
  const fields = {} as Record<keyof Entry, HTMLInputElement>;
  const grid = el('div', undefined, 'wealth-grid');
  const field = (key: keyof Entry, label: string, required: boolean, hint: string) => {
    const wrapper = el('label', label);
    const input = el('input');
    input.name = key;
    input.type = key === 'month' ? 'month' : 'text';
    input.required = required;
    if (key === 'month') input.max = previousCompleteMonth();
    if (key !== 'month') {
      input.inputMode = 'decimal';
      input.placeholder = required ? '填写金额' : '未知可留空';
    }
    fields[key] = input;
    wrapper.append(input, el('small', hint, 'muted'));
    grid.append(wrapper);
  };
  field('month', '记录月份', true, '已结束的月份；按月末汇总，不是逐笔交易日期。');
  field(
    'income',
    '实际收入（元）',
    true,
    '税后工资、经营净收入等；不计账户间转账、借款或投资赎回本金。'
  );
  field('expense', '生活支出（元）', true, '不含转账、买入投资及下面单列的贷款本金和利息。');
  field('interest', '贷款利息（元，可选）', false, '没有利息可填 0，未知留空。');
  field('principal', '偿还贷款本金（元，可选）', false, '本金单列，不重复算作生活支出。');
  field('cash', '月末账外现金（元，可选）', false, '不含证券账户中的现金，未知留空。');
  const demo = el('details', undefined, 'wealth-example');
  demo.append(
    el('summary', '一个例子：本月到底存下多少？'),
    el(
      'p',
      '合成示例：收入 12,000 元、生活支出 7,000 元、利息 500 元，则已知储蓄 4,500 元；若再还本金 1,000 元，剩余 3,500 元。示例不会写入账本。'
    )
  );
  const error = el('p', '', 'wealth-error');
  error.setAttribute('role', 'alert');
  const submit = el('button', '保存草稿并核对');
  submit.type = 'submit';
  form.append(
    el('p', '直接填元，不必提供账户号或姓名。先保存草稿，再确认入账。', 'muted'),
    demo,
    grid,
    el('p', '这是月度摘要，不是完整资产负债表；未填写的项目不会被当作已核实的零。', 'muted'),
    error,
    submit
  );
  form.onsubmit = (event) => {
    event.preventDefault();
    try {
      const input = Object.fromEntries(
        Object.entries(fields).map(([key, element]) => [key, element.value])
      ) as Entry;
      error.textContent = '';
      save(monthlyEntry(input));
    } catch (cause) {
      error.textContent = cause instanceof Error ? cause.message : '请核对填写内容。';
    }
  };
  return form;
}

export const householdMoney = (v: number | undefined | null) =>
  v == null
    ? '待核对'
    : (v / 100).toLocaleString('zh-CN', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
      }) + ' 元';

export function householdInputSummary(input: Facts) {
  const section = el('div', undefined, 'wealth-summary');
  section.append(
    el('h4', input.from + ' 至 ' + input.asOf),
    el(
      'p',
      '金额为人民币。' + (input.complete ? '提交者声明记录完整。' : '这份记录不承诺完整覆盖。'),
      'muted'
    )
  );
  const labels: Record<string, string> = {
    income: '收入',
    expense: '生活支出',
    interest: '贷款利息',
    principal: '偿还本金',
    transfer: '内部转账',
    cash: '账外现金',
    debt: '负债'
  };
  const quick = isMonthlyEntry(input);
  if (quick) section.append(el('p', '来源：手工月度摘要', 'muted'));
  for (const [caption, rows] of [
    ['已记录收支', input.payments],
    ['余额', input.balances],
    ['计划', input.plans]
  ] as const) {
    if (!rows.length) continue;
    const list = el('ul');
    for (const row of rows) {
      const dates =
        'date' in row
          ? row.date
          : 'start' in row
            ? row.start + ' 至 ' + row.end
            : 'due' in row && row.due
              ? '到期 ' + row.due
              : '';
      list.append(
        el(
          'li',
          (labels[row.kind] ?? row.kind) +
            ' ' +
            householdMoney(row.cents) +
            (quick ? '' : (dates ? ' · ' + dates : '') + ' · ' + row.source)
        )
      );
    }
    section.append(el('h4', caption), list);
  }
  if (input.uncovered.length)
    section.append(el('p', '仍待核对：' + input.uncovered.join('；'), 'muted'));
  if (input.assumptions || input.objectives.length)
    section.append(el('p', '这份记录包含规划假设或目标，请展开完整数据进行核对。', 'muted'));
  return section;
}
