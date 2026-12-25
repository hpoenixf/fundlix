import type { cashflowPeriod } from '../household/cashflow-period.mts';
import { householdFunds } from './household-funds.mts';
import type { Coverage, PolicyView, policyMatrix } from '../household/coverage-record.mts';
import { householdMoney } from './household-entry.mts';

type Request = <T>(body: unknown) => Promise<T>;
const element = <K extends keyof HTMLElementTagNameMap>(tag: K, text?: string) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
};
const button = (label: string, run: () => void) => {
  const b = element('button', label);
  b.type = 'button';
  b.className = 'secondary';
  b.onclick = run;
  return b;
};
function field(parent: HTMLElement, label: string, input: HTMLElement) {
  input.setAttribute('aria-label', label);
  const row = element('label', label);
  row.append(input);
  parent.append(row);
}
function select(options: readonly string[], value: string) {
  const e = element('select');
  for (const v of options) e.add(new Option(v, v));
  e.value = value;
  return e;
}
function section(label: string) {
  const outer = element('details');
  outer.className = 'wealth-example';
  outer.append(element('summary', label));
  return outer;
}
const freq = { monthly: '月缴', quarterly: '季缴', annual: '年缴', once: '趸缴' };
const thisMonth = () => {
  const now = new Date();
  return String(now.getFullYear()) + '-' + String(now.getMonth() + 1).padStart(2, '0');
};
export function householdFinance(request: Request, latest: string | null) {
  const wrap = element('div');
  const cash = section('现金流盘点与储蓄率'),
    policies = section('我的保单');
  cash.append(element('p', '从已确认的家庭账本读取，选一个月或连续最多十二个月，无需重新填账。'));
  const grid = element('form');
  grid.className = 'wealth-grid';
  const from = element('input'),
    to = element('input');
  from.type = to.type = 'month';
  from.required = to.required = true;
  from.value = to.value = latest?.slice(0, 7) ?? thisMonth();
  field(grid, '开始月份', from);
  field(grid, '截至月份', to);
  const run = element('button', '查看盘点');
  run.type = 'submit';
  grid.append(run);
  const readout = element('div');
  readout.setAttribute('role', 'status');
  cash.append(grid, readout);
  grid.onsubmit = async (ev) => {
    ev.preventDefault();
    if (from.value > to.value) {
      readout.textContent = '开始月份不能晚于截至月份。';
      return;
    }
    run.disabled = true;
    readout.textContent = '正在读取账本…';
    try {
      const r = await request<ReturnType<typeof cashflowPeriod>>({
        action: 'cashflow-period',
        from: from.value,
        through: to.value
      });
      if (!wrap.isConnected) return;
      readout.replaceChildren(
        element('h4', r.from === r.through ? r.from : r.from + ' 至 ' + r.through)
      );
      if (r.missingMonths.length)
        readout.append(
          element(
            'p',
            '未查到已确认账本的月份：' + r.missingMonths.join('、') + '。这些月份不按零处理。'
          )
        );
      if (!r.observedMonths) return;
      readout.append(
        element(
          'p',
          '已记录收入 ' +
            householdMoney(r.known.income ? r.income : null) +
            ' · 生活支出和利息 ' +
            householdMoney(r.known.expense && r.known.interest ? r.expense + r.interest : null)
        ),
        element(
          'p',
          '收支结余 ' +
            householdMoney(r.computable ? r.knownSavingCents : null) +
            ' · 还本后现金结余 ' +
            householdMoney(r.principalKnown ? r.afterPrincipalCents : null)
        ),
        element(
          'p',
          (r.complete ? '储蓄率' : '已记录收支的储蓄率') +
            '：' +
            (r.savingRate === null
              ? '暂不可算'
              : new Intl.NumberFormat('zh-CN', {
                  style: 'percent',
                  maximumFractionDigits: 2
                }).format(r.savingRate))
        ),
        element(
          'p',
          r.savingRate === null
            ? '需有完整月份的收入、支出、利息记录，且合计收入大于零。'
            : '储蓄率 =（收入 − 生活支出 − 利息）÷ 收入。还贷款本金不算消费。'
        )
      );
      if (!r.complete) readout.append(element('small', '只覆盖已记录的项目，不代表家庭全部收支。'));
    } catch {
      readout.textContent = '未能读取。请选择最多连续十二个月，或重新打开家庭账本。';
    } finally {
      run.disabled = false;
    }
  };
  policies.append(
    element('p', '维护家庭保障摘要，不上传原件、不向模型发送，也不会自动分享或设置提醒。')
  );
  const content = element('div'),
    status = element('p');
  status.setAttribute('role', 'status');
  policies.append(content, status);
  let loaded = false,
    busy = false,
    records: PolicyView[] = [],
    matrix: ReturnType<typeof policyMatrix> | null = null,
    policyMember = '所有成员';
  const update = async (fn: () => Promise<void>) => {
    if (busy) return;
    busy = true;
    content.inert = true;
    try {
      await fn();
    } catch {
      status.textContent = '未能完成，记录可能已变更。请重新读取后再试。';
      content.append(button('重新读取保单', () => void update(load)));
    } finally {
      busy = false;
      content.inert = false;
    }
  };
  async function load() {
    const response = await request<{
      policies: PolicyView[];
      matrix: ReturnType<typeof policyMatrix>;
    }>({
      action: 'policies',
      asOf: (() => {
        const d = new Date();
        return thisMonth() + '-' + String(d.getDate()).padStart(2, '0');
      })()
    });
    records = response.policies;
    matrix = response.matrix;
    loaded = true;
    render();
  }
  function render() {
    content.replaceChildren(button('新增保单', () => edit()));
    status.textContent = '';
    const active = records.filter((r) => !r.archived),
      archived = records.filter((r) => r.archived);
    if (!active.length)
      content.append(element('p', '暂无在册保单。先记下险种、保费、缴费期和保障期。'));
    if (!matrix?.rows.some((r) => r.member === policyMember)) policyMember = '所有成员';
    if (matrix && matrix.rows.length) {
      const filter = select(['所有成员', ...matrix.rows.map((r) => r.member)], policyMember);
      if (!filter.value) {
        filter.value = '所有成员';
        policyMember = '所有成员';
      }
      filter.setAttribute('aria-label', '保单家庭成员筛选');
      filter.onchange = () => {
        policyMember = filter.value;
        render();
      };
      field(content, '家庭成员（保单筛选）', filter);
      const coverage = element('section');
      coverage.className = 'wealth-summary';
      coverage.append(
        element('h4', '保障矩阵 · 在册保单'),
        element(
          'p',
          matrix.year +
            ' 年预计合同保费 ' +
            householdMoney(matrix.totalYearPremiumCents) +
            '（全家；不等于实缴）'
        )
      );
      for (const m of matrix.rows.filter(
        (row) => policyMember === '所有成员' || row.member === policyMember
      )) {
        const kinds = m.categories
          .map((c) => c.type + (c.count ? ' ' + c.count + ' 份' : ' 未登记'))
          .join(' · ');
        coverage.append(
          element('h4', m.member),
          element('p', kinds + ' · 合同保费 ' + householdMoney(m.yearPremiumCents))
        );
      }
      coverage.append(
        element('small', '只统计已登记且未归档的保单份数；不是承保、理赔或保障充分性判断。')
      );
      content.append(
        coverage,
        button('分享全家脱敏摘要', () => share(matrix!.sharePreview))
      );
    }
    function share(text: string) {
      const preview = element('textarea');
      preview.readOnly = true;
      preview.value = text;
      preview.setAttribute('aria-label', '脱敏分享预览');
      content.replaceChildren(
        element('h4', '分享前请核对'),
        preview,
        button('复制摘要', async () => {
          try {
            await navigator.clipboard.writeText(preview.value);
            status.textContent = '摘要已复制，尚未发送给任何人。';
          } catch {
            preview.focus();
            preview.select();
            status.textContent = '请用系统复制操作；尚未发送。';
          }
        }),
        button('返回保单', render)
      );
    }
    const line = (r: PolicyView) => {
      const p = r.input,
        row = element('section');
      row.append(
        element('h4', p.type + ' · ' + p.insured),
        element(
          'p',
          freq[p.frequency] +
            ' ' +
            householdMoney(p.premiumCents) +
            ' · 下次预计缴费 ' +
            (r.nextPremium ?? '无待到期缴费')
        ),
        element(
          'p',
          '保障期：' +
            p.coverFrom +
            ' 至 ' +
            (p.coverThrough ?? '未指定到期日') +
            '。续保核对：' +
            (p.renewalReview ?? '未设置') +
            '。'
        )
      );
      if (!r.archived)
        row.append(
          element(
            'p',
            '缴费期 ' +
              p.payFrom +
              ' 至 ' +
              p.payThrough +
              ' · 共 ' +
              r.paymentPeriods +
              ' 期；' +
              (r.scheduledEndPassed ? '预计缴费期限已过，不能据此认定缴清。' : '实际缴费尚未记录。')
          )
        );
      if (!r.archived)
        row.append(
          button('编辑', () => edit(r)),
          button('分享脱敏摘要', () => share(r.sharePreview)),
          button('归档', () => {
            content.replaceChildren(
              element('p', '归档后不再列入在册保单。历史摘要保留，不会取消保险合同。'),
              button(
                '确认归档',
                () =>
                  void update(async () => {
                    await request({
                      action: 'policy-archive',
                      id: r.id,
                      previous: r.revision,
                      confirm: true
                    });
                    await load();
                    status.textContent = '已归档。';
                  })
              ),
              button('取消', render)
            );
          })
        );
      return row;
    };
    for (const r of active.filter(
      (r) => policyMember === '所有成员' || r.input.insured === policyMember
    ))
      content.append(line(r));
    const historical = archived.filter(
      (r) => policyMember === '所有成员' || r.input.insured === policyMember
    );
    if (historical.length) {
      const a = section('已归档（' + historical.length + '）');
      for (const r of historical) a.append(line(r));
      content.append(a);
    }
  }
  function edit(r?: PolicyView) {
    status.textContent = '';
    const form = element('form');
    form.className = 'wealth-form';
    const grid = element('div');
    grid.className = 'wealth-grid';
    form.append(grid);
    const p = r?.input;
    const id = r?.id ?? crypto.randomUUID();
    const type = select(
      ['医疗险', '重疾险', '意外险', '寿险', '年金险', '其他'],
      p?.type ?? '医疗险'
    );
    const insured = select(['本人', '家人 A', '家人 B', '家人 C', '家人 D'], p?.insured ?? '本人');
    const frequency = element('select');
    for (const [k, v] of Object.entries(freq)) frequency.add(new Option(v, k));
    frequency.value = p?.frequency ?? 'annual';
    const premium = element('input');
    premium.type = 'text';
    premium.inputMode = 'decimal';
    premium.required = true;
    premium.pattern = '[0-9]+([.][0-9]{1,2})?';
    premium.value = p ? (p.premiumCents / 100).toFixed(2) : '';
    field(grid, '险种', type);
    field(grid, '被保人代号', insured);
    field(grid, '每期保费（人民币元）', premium);
    field(grid, '缴费频率', frequency);
    const day = (label: string, value?: string | null, required = true) => {
      const i = element('input');
      i.type = 'date';
      i.required = required;
      i.min = '1900-01-01';
      i.max = '2300-12-31';
      i.value = value ?? '';
      field(grid, label, i);
      return i;
    };
    const payFrom = day('首次缴费日', p?.payFrom),
      payThrough = day('缴费截止日', p?.payThrough),
      coverFrom = day('保障开始日', p?.coverFrom),
      coverThrough = day('保障到期日（未指定可留空）', p?.coverThrough, false),
      renewal = day('续保核对日（可选）', p?.renewalReview, false);
    const alignOnce = () => {
      payThrough.disabled = frequency.value === 'once';
      if (payThrough.disabled) payThrough.value = payFrom.value;
    };
    alignOnce();
    frequency.onchange = alignOnce;
    payFrom.onchange = alignOnce;
    const save = element('button', '保存保单');
    save.type = 'submit';
    form.append(save, button('取消', render));
    form.onsubmit = (e) => {
      e.preventDefault();
      const [whole, part = ''] = premium.value.split('.');
      const cents = Number(whole) * 100 + Number(part.padEnd(2, '0'));
      if (
        !Number.isSafeInteger(cents) ||
        cents <= 0 ||
        cents > 100_000_000_000 ||
        payFrom.value > payThrough.value ||
        (coverThrough.value && coverFrom.value > coverThrough.value)
      ) {
        status.textContent = '请核对保费、缴费期及保障期。';
        return;
      }
      const input: Coverage = {
        type: type.value as Coverage['type'],
        insured: insured.value as Coverage['insured'],
        currency: 'CNY',
        premiumCents: cents,
        frequency: frequency.value as Coverage['frequency'],
        payFrom: payFrom.value,
        payThrough: payThrough.value,
        coverFrom: coverFrom.value,
        coverThrough: coverThrough.value || null,
        renewalReview: renewal.value || null
      };
      void update(async () => {
        await request({
          action: 'policy-save',
          id,
          previous: r?.revision ?? null,
          input
        });
        await load();
        status.textContent = '保单已保存。';
      });
    };
    content.replaceChildren(
      element('h4', r ? '编辑保单' : '新增保单'),
      element('p', '只填写核对所需的摘要。不要填写真实姓名、证件号或健康资料。'),
      form
    );
  }
  policies.ontoggle = () => {
    if (policies.open && !loaded) void update(load);
  };
  wrap.append(householdFunds(request), cash, policies);
  return wrap;
}
