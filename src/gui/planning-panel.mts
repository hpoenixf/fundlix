import type { planningPreview, planningExamples } from '../finance/planning/workbench.mts';

type Result = ReturnType<typeof planningPreview>;
const money = (value: string | number) =>
  (Number(value) / 100).toLocaleString('zh-CN', { maximumFractionDigits: 2 }) + ' 元';
function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = '') {
  const element = document.createElement(tag);
  element.textContent = text;
  return element;
}

export function planningPanel(call: <T>(body: unknown) => Promise<T>) {
  const panel = el('dialog');
  panel.id = 'planning-panel';
  panel.setAttribute('aria-label', '养老试算');
  let sequence = 0,
    isSample = false;
  const action = (text: string, fn: () => void) => {
    const button = el('button', text);
    button.type = 'button';
    button.onclick = fn;
    return button;
  };
  const header = el('header');
  header.append(
    el('h2', '养老试算'),
    action('关闭并清空', () => panel.close())
  );
  const summary = el('section');
  summary.setAttribute('role', 'status');
  summary.className = 'plan-result';
  const form = el('form');
  form.autocomplete = 'off';
  form.noValidate = true;
  const fields = el('div');
  fields.className = 'plan-edit-groups';
  const fieldGroup = (title: string) => {
    const group = el('fieldset');
    group.className = 'plan-field-card plan-fields';
    group.append(el('legend', title));
    return group;
  };
  const ageFields = fieldGroup('1 · 年龄和退休目标');
  const savingFields = fieldGroup('2 · 养老钱和储蓄');
  const options = el('details');
  options.className = 'plan-options';
  const optionalFields = el('div');
  optionalFields.className = 'plan-fields';
  options.append(el('summary', '养老金及月储蓄上限（选填）'), optionalFields);
  fields.append(ageFields, savingFields);
  const field = (parent: HTMLElement, title: string, optional = false) => {
    const label = el('label', title);
    const input = el('input');
    input.required = !optional;
    input.inputMode = 'decimal';
    input.pattern = '(0|[1-9][0-9]{0,8})([.][0-9]{1,2})?';
    label.append(input);
    parent.append(label);
    return input;
  };
  const now = field(ageFields, '现在几岁');
  const stop = field(ageFields, '几岁退休');
  const until = field(ageFields, '算到几岁生日');
  const spending = field(ageFields, '退休后每月花多少（元）');
  const principal = field(savingFields, '已存的养老钱（元）');
  const saving = field(savingFields, '退休前每月存多少（元）');
  const budget = field(optionalFields, '月储蓄上限（元，选填）', true);
  const pensionLabel = el('label', '每月养老金');
  const pension = el('select');
  pension.required = true;
  for (const [text, value] of [
    ['暂不计入', 'excluded'],
    ['按起领年龄计入', 'specified']
  ])
    pension.add(new Option(text, value));
  pensionLabel.append(pension);
  optionalFields.append(pensionLabel);
  const starts = field(optionalFields, '起领年龄');
  const amount = field(optionalFields, '每月养老金（元）');
  const showPension = () => {
    for (const input of [starts, amount]) {
      input.disabled = pension.value !== 'specified';
      input.parentElement!.hidden = input.disabled;
    }
  };
  pension.onchange = showPension;
  showPension();
  for (const input of [now, stop, until, starts]) {
    input.pattern = '(0|[1-9][0-9]{0,2})';
    input.inputMode = 'numeric';
  }
  const goal = el('label', '想用这段时间做什么？（选填，不影响计算）');
  const note = el('textarea');
  note.placeholder = '仅在本页保留，可只写想法。';
  goal.append(note);
  const change = el('details');
  change.append(
    el('summary', '如果休息一年，养老钱会少多少？'),
    el('p', '假设生活费另有来源。接下来 12 个月，收入少多少就少存多少，之后恢复原来的储蓄。')
  );
  const loss = field(change, '这一年每月少存多少（元）', true);
  const error = el('p');
  error.setAttribute('role', 'alert');
  const invalid = (input: HTMLInputElement, reason: string) => {
    if (optionalFields.contains(input)) options.open = true;
    if (change.contains(input)) change.open = true;
    input.parentElement!.append(error);
    error.textContent = reason;
    input.focus();
    input.scrollIntoView({ block: 'center' });
  };
  const reset = () => {
    sequence++;
    summary.replaceChildren();
    summary.removeAttribute('data-complete');
    error.remove();
    cancel.hidden = !loss.value;
    submit.textContent = loss.value ? '重新计算并比较' : '计算养老缺口';
  };
  const submit = el('button', '计算养老缺口');
  const compare = action('比较停存一年', () => {
    change.open = true;
    loss.value = saving.value;
    void calculate();
  });
  const cancel = action('恢复原方案', () => {
    loss.value = '';
    void calculate();
  });
  cancel.hidden = true;
  const calculate = async () => {
    reset();
    if (loss.value) change.open = true;
    for (const input of [now, stop, until, starts]) {
      if (!input.disabled && (!input.validity.valid || Number(input.value) > 125))
        return invalid(input, '请填写 0 到 125 之间的整数。');
    }
    if (Number(stop.value) <= Number(now.value)) return invalid(stop, '退休年龄要大于现在的年龄。');
    if (Number(until.value) <= Number(stop.value))
      return invalid(until, '规划结束年龄要大于退休年龄。');
    if (Number(loss.value) > Number(saving.value))
      return invalid(loss, '每月少存的金额不能超过原来的月储蓄。');
    for (const input of [spending, principal, saving, budget, amount, loss]) {
      if (!input.disabled && !input.validity.valid)
        return invalid(input, '请用数字填写金额，最多 9 位整数、2 位小数。');
    }
    const stamp = sequence;
    summary.textContent = '正在试算…';
    try {
      const result = await call<Result>({
        principal: principal.value,
        monthlySaving: saving.value,
        monthlySpending: spending.value,
        currentAge: Number(now.value),
        stopAge: Number(stop.value),
        planThroughAge: Number(until.value),
        ...(budget.value ? { budget: budget.value } : {}),
        pension:
          pension.value === 'specified'
            ? { kind: 'specified', fromAge: Number(starts.value), monthly: amount.value }
            : { kind: 'excluded' },
        ...(loss.value ? { firstYearIncomeLoss: loss.value } : {})
      });
      if (stamp !== sequence) return;
      const scenario = result.comparison;
      const hero = el('div');
      hero.className = 'plan-hero';
      const caption = el('small', isSample ? '示例方案 · 仅供体验' : '本次方案 · 估算');
      const headline = el('h3');
      if (Number(result.gap)) {
        const value = el('strong', money(result.gap));
        headline.append('退休时还差 ', value);
      } else {
        headline.textContent = '按计划储蓄，退休时没有缺口';
      }
      headline.className = 'plan-headline';
      headline.tabIndex = -1;
      const minimum = el('p');
      minimum.className = 'plan-minimum';
      minimum.append('从现在起每月至少存 ', el('strong', money(result.minimum)));
      hero.append(caption, headline, minimum);
      if (result.budgetMargin !== null)
        hero.append(
          el(
            'p',
            Number(result.budgetMargin) < 0
              ? '比你的月储蓄上限多 ' + money(-Number(result.budgetMargin))
              : '月储蓄上限还可结余 ' + money(result.budgetMargin)
          )
        );

      const edit = action('调整方案', () => {
        editHeading.focus({ preventScroll: true });
        editHeading.scrollIntoView({ block: 'start' });
      });
      hero.append(edit);

      // The result is shared by the calculator/CLI. Present the existing
      // figures and entered assumptions without implementing another model.
      const stages = el('ol');
      stages.className = 'plan-stages';
      const enteredMoney = (field: HTMLInputElement) =>
        Number(field.value).toLocaleString('zh-CN', { maximumFractionDigits: 2 }) + ' 元';
      const metric = (label: string, value: string) => {
        const item = el('div');
        item.className = 'plan-metric';
        item.append(el('dt', label), el('dd', value));
        return item;
      };
      const stage = (title: string, items: HTMLElement[], note?: string) => {
        const row = el('li');
        const figures = el('dl');
        figures.append(...items);
        row.append(el('h4', title), figures);
        if (note) row.append(el('small', note));
        stages.append(row);
      };
      stage('现在 · ' + Number(now.value) + ' 岁', [
        metric('已有养老本金', enteredMoney(principal)),
        metric('按当前计划每月存', enteredMoney(saving))
      ]);
      stage('退休时 · ' + Number(stop.value) + ' 岁', [
        metric('目标养老本金', money(result.target)),
        metric('预计积累', money(result.projected))
      ]);
      stage(
        '退休后 · 算至 ' + Number(until.value) + ' 岁生日',
        [metric('每月计划支出', enteredMoney(spending))],
        pension.value === 'specified'
          ? '计入从 ' + Number(starts.value) + ' 岁起每月 ' + enteredMoney(amount) + ' 的养老金。'
          : '本方案暂不计入养老金。'
      );
      summary.replaceChildren(hero, stages);
      summary.dataset.complete = 'true';
      if (scenario) {
        const details = el('details');
        details.append(el('summary', '查看前 12 个月的储蓄变化'));
        for (const item of scenario.months)
          details.append(
            el(
              'p',
              '第 ' + item.month + ' 月　' + money(item.baseline) + ' → ' + money(item.changed)
            )
          );
        const alternative = el('section');
        alternative.className = 'plan-alternative';
        alternative.append(
          el('h3', '如果少存一年'),
          el(
            'p',
            '每月少存 ' +
              enteredMoney(loss) +
              '，一年后恢复，退休缺口 ' +
              money(scenario.gap) +
              '，增加 ' +
              money(scenario.delta)
          ),
          details
        );
        summary.append(alternative);
      }
      summary.append(
        el(
          'p',
          result.earliestAge === null
            ? '按原来的月储蓄，在规划结束前退休都会有缺口。'
            : '按原来的月储蓄，最早在 ' + result.earliestAge + ' 岁退休就能覆盖这段支出。'
        )
      );
      headline.focus({ preventScroll: true });
      panel.scrollTop = 0;
    } catch {
      if (stamp === sequence) {
        summary.textContent = '暂时无法试算，填写的内容还在。请稍后重试。';
        panel.scrollTop = 0;
      }
    }
  };
  form.oninput = (e) => {
    if (e.target !== note) {
      if (e.target !== loss) isSample = false;
      reset();
    }
  };
  const sample = action('用示例算一遍', () => {
    if (
      [now, stop, until, spending, principal, saving, budget, starts, amount, loss].some(
        (input) => input.value
      ) &&
      !window.confirm('用示例替换已填写的年龄和金额？')
    )
      return;
    isSample = true;
    change.open = false;
    options.open = false;
    principal.value = '180000';
    saving.value = '3000';
    spending.value = '8000';
    now.value = '50';
    stop.value = '60';
    until.value = '70';
    pension.value = 'specified';
    showPension();
    starts.value = '65';
    amount.value = '3000';
    budget.value = loss.value = '';
    void calculate();
  });
  const examples = el('details');
  const exampleHeading = el('summary', '为什么不能拿全部资产做养老本金？');
  const body = el('p');
  body.setAttribute('role', 'status');
  let reading = false;
  let verified = false;
  const retryExample = action('重新核对示例', () => void readExample());
  retryExample.hidden = true;
  examples.append(exampleHeading, body, retryExample);
  async function readExample() {
    if (!examples.open || !panel.isConnected || reading || verified) return;
    reading = true;
    retryExample.setAttribute('aria-disabled', 'true');
    body.textContent = '正在核对…';
    try {
      const v = await call<ReturnType<typeof planningExamples>>({ example: true });
      if (!panel.isConnected) return;
      body.textContent =
        '合成例子一，10 万元扣除 3 万备用金和 2 万学费，剩 ' +
        v.availableYuan +
        ' 元。例子二，30 万元中 24 万受限，6 万现金保留 5 万底线。每月净入 4,000 元，第 ' +
        v.bindingMonth +
        ' 月另付 2 万，未来 12 个月最多每月多存 ' +
        v.additionalYuan +
        ' 元。例子三，50 万元扣除 12 万备用金和 20 万学费，剩 18 万元。';
      verified = true;
      if (document.activeElement === retryExample) exampleHeading.focus();
      retryExample.hidden = true;
    } catch {
      if (!panel.isConnected) return;
      body.textContent = '暂时无法核对示例。可以重新核对，已填方案不会改变。';
      retryExample.hidden = false;
    } finally {
      reading = false;
      retryExample.removeAttribute('aria-disabled');
    }
  }
  examples.ontoggle = () => void readExample();
  const custom = action('比较少存后的缺口', () => {
    if (!loss.value) return invalid(loss, '请填写每月少存的金额，或直接选择停存一年。');
    void calculate();
  });
  change.append(custom, goal);
  form.onsubmit = (e) => {
    e.preventDefault();
    void calculate();
  };
  const controls = el('div');
  controls.className = 'plan-submit-row';
  controls.append(submit, compare, cancel);
  const editHeading = el('h3', '设置你的方案');
  editHeading.className = 'plan-editor-title';
  editHeading.tabIndex = -1;
  const modelDetails = el('details');
  modelDetails.className = 'plan-method';
  modelDetails.append(
    el('summary', '计算口径与隐私'),
    el(
      'p',
      '按零收益、零通胀计算。退休当年起停止储蓄，开始支取生活费。这里是固定假设下的试算，不是收益预测，也不读取你的全部资产。'
    ),
    el(
      'p',
      '年龄和金额只用于本次试算。想法只留在本页，不调用模型，不写入账本、记忆或对话。关闭即清空。'
    )
  );
  form.append(editHeading, fields, options, controls, change);
  sample.className = 'plan-sample';
  panel.append(
    header,
    el('p', '看看离理想退休还有多远。仅试算，不保存；不计收益和通胀。'),
    summary,
    sample,
    form,
    examples,
    modelDetails
  );
  const clear = () => panel.close();
  window.addEventListener('pagehide', clear, { once: true });
  panel.onclose = () => {
    window.removeEventListener('pagehide', clear);
    sequence++;
    panel.remove();
  };
  document.body.append(panel);
  panel.showModal();
}
