import { retirementProgressExample } from './retirement-progress-example.mts';
import type {
  retirementProgressReview,
  RetirementProgressRecord
} from '../household/retirement-progress-history.mts';
type Preview = ReturnType<typeof retirementProgressReview>;
type Saved = { persisted: true; record: RetirementProgressRecord; duplicate?: boolean };
type History = { versions: { version: string; targetId: string; asOf: string }[] };

type Request = <T>(body: unknown) => Promise<T>;
function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, cls?: string) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (cls) node.className = cls;
  return node;
}
function button(label: string, handler: () => void) {
  const node = element('button', label, 'secondary');
  node.type = 'button';
  node.onclick = handler;
  return node;
}
function money(raw: string | null | undefined) {
  if (raw == null) return '未知';
  const n = BigInt(raw),
    abs = n < 0n ? -n : n;
  return (
    (n < 0n ? '-' : '') +
    (abs / 100n).toString() +
    '.' +
    (abs % 100n).toString().padStart(2, '0') +
    ' 元'
  );
}

export function retirementProgressPanel(request: Request) {
  const panel = element('details', undefined, 'wealth-example');
  const editor = element('textarea');
  const result = element('section', undefined, 'wealth-result');
  const notice = element('p', '手填试算，不修改家庭账本。', 'muted');
  notice.setAttribute('role', 'status');
  editor.setAttribute('aria-label', '养老目标复盘 JSON');
  editor.spellcheck = false;
  editor.rows = 8;
  let sequence = 0;
  let reviewed: { input: unknown; preview: string } | null = null;
  let saving = false;
  let foldedDuringSave = false;
  let needsHistory = false;
  const versions = element('section');
  function invalidate(message: string) {
    sequence++;
    result.replaceChildren();
    versions.replaceChildren();
    reviewed = null;
    save.disabled = true;
    notice.textContent = message;
  }
  function clear() {
    if (saving) return;
    editor.value = '';
    invalidate(
      needsHistory
        ? '保存结果未知，请刷新历史核对；不会自动重试。'
        : '当前试算已清空；已保存的快照不受影响。'
    );
  }
  editor.oninput = () => {
    if (!saving) invalidate('输入已修改，请重新复算。');
  };
  const example = button('载入合成示例', () => {
    if (saving) return;
    editor.value = JSON.stringify(retirementProgressExample(), null, 2);
    invalidate('已载入合成示例，不是您的家庭数据。');
  });
  function render(v: Preview['progress']) {
    result.replaceChildren();
    result.append(
      element('h3', '本期养老目标差额'),
      element('p', money(v.attribution.differenceCents)),
      element('p', '复盘截至：' + v.attribution.closingAsOf),
      element('p', '按计划本期应有：' + money(v.attribution.plannedClosingCents)),
      element('p', '本期实际本金：' + money(v.attribution.actualClosingCents)),
      element('p', '期初差异：' + money(v.attribution.components.openingVariance)),
      element('p', '实际存入与计划差：' + money(v.attribution.components.contributionVariance)),
      element('p', '估值变化：' + money(v.attribution.components.valuation)),
      element('p', '跨目标资金转入转出净影响：' + money(v.attribution.components.transfer)),
      element('p', '未解释差额：' + money(v.attribution.unattributedCents)),
      element('p', '原计划每月存：' + money(v.contributions.plannedMonthlySavingCents)),
      element(
        'p',
        '预算口径：' +
          (v.contributions.budgetBasis === 'total'
            ? '月度总存款上限（含原计划）'
            : v.contributions.budgetBasis === 'additional'
              ? '原计划之外可追加额'
              : '未提供预算')
      ),
      element('p', '月度总存款上限：' + money(v.contributions.totalMonthlyBudgetCents)),
      element(
        'p',
        '恢复原计划：每月总存 ' + money(v.contributions.originalPlan.minimumMonthlySavingCents)
      ),
      element(
        'p',
        '达到养老需求：每月总存 ' + money(v.contributions.retirementNeed.minimumMonthlySavingCents)
      )
    );
    for (const [label, target] of [
      ['恢复原计划', v.contributions.originalPlan],
      ['达到养老需求', v.contributions.retirementNeed]
    ] as const) {
      result.append(
        element('p', label + '还需比原计划多存：' + money(target.additionalMonthlySavingCents)),
        element(
          'p',
          label +
            '预算余量：' +
            money(target.budgetMarginCents) +
            '（' +
            (target.budgetStatus === 'over-limit'
              ? '超预算'
              : target.budgetStatus === 'within-limit'
                ? '未超预算'
                : '未知') +
            '）'
        )
      );
    }
    for (const [label, cash] of [
      ['恢复原计划', v.cashFloor.originalPlan],
      ['达到养老需求', v.cashFloor.retirementNeed]
    ] as const) {
      result.append(
        element(
          'p',
          label +
            '现金底线：' +
            (cash.firstShortfall
              ? cash.firstShortfall.date + ' 首次不足 ' + money(cash.firstShortfall.shortfallCents)
              : cash.status === 'unknown'
                ? '证据不足，未知'
                : '仅在已核对月份内未见不足')
        )
      );
    }
    const missingLabels: Record<string, string> = {
      closing: '期末余额',
      openingVariance: '期初差异',
      contributionVariance: '入金覆盖',
      valuation: '估值变化',
      transfer: '跨目标转入转出'
    };
    if (v.attribution.missing.length)
      result.append(
        element(
          'p',
          '仍需核对：' + v.attribution.missing.map((x) => missingLabels[x] ?? x).join('、')
        )
      );
    const detail = element('details');
    detail.append(
      element('summary', '查看证据和完整结果'),
      element('pre', JSON.stringify(v, null, 2))
    );
    result.append(detail);
  }
  const run = button('复算养老目标', () => {
    if (saving) return;
    invalidate('正在核对…');
    const current = sequence;
    void (async () => {
      try {
        if (new TextEncoder().encode(editor.value).length > 16000) throw Error();
        const input: unknown = JSON.parse(editor.value);
        const response = await request<Preview>({
          action: 'retirement-progress-preview',
          input
        });
        if (current !== sequence || !panel.isConnected || !panel.open) return;
        if (response.persisted !== false) throw Error();
        render(response.progress);
        if (
          typeof response.previewSha256 === 'string' &&
          /^[a-f0-9]{64}$/.test(response.previewSha256)
        ) {
          reviewed = { input, preview: response.previewSha256 };
          save.disabled = needsHistory;
        }
        notice.textContent = '试算完成，未保存、不入账。';
      } catch {
        if (current !== sequence || !panel.isConnected || !panel.open) return;
        result.replaceChildren();
        notice.textContent = '试算未完成，请检查输入、资料范围和当前授权。';
      }
    })();
  });
  const cancel = button('取消并清空', () => {
    if (saving) return;
    clear();
    panel.open = false;
  });
  function busy(value: boolean) {
    saving = value;
    editor.disabled = example.disabled = run.disabled = cancel.disabled = history.disabled = value;
    save.disabled = value || reviewed === null || needsHistory;
  }
  const save = button('确认保存本次试算', () => {
    if (saving || needsHistory || !reviewed) return;
    const accepted = reviewed;
    reviewed = null;
    foldedDuringSave = false;
    busy(true);
    notice.textContent = '已提交保存确认，等待回执；关闭不等于撤回。';
    void (async () => {
      try {
        const response = await request<Saved>({
          action: 'retirement-progress-confirm',
          input: accepted.input,
          preview: accepted.preview,
          confirm: true
        });
        if (!response.persisted || response.record.previewSha256 !== accepted.preview)
          throw Error();
        if (!panel.isConnected) return;
        if (panel.open && !foldedDuringSave) render(response.record.progress);
        notice.textContent = '已保存试算快照：' + response.record.version + '（未修改账本）';
      } catch {
        needsHistory = true;
        if (panel.isConnected) notice.textContent = '保存结果未知，请刷新历史核对；不会自动重试。';
      } finally {
        busy(false);
      }
    })();
  });
  save.disabled = true;
  const history = button('读取已保存试算历史', () => {
    if (saving) return;
    invalidate('正在读取历史…');
    const current = sequence;
    void (async () => {
      try {
        const saved = await request<History>({ action: 'retirement-progress-history' });
        if (current !== sequence || !panel.isConnected || !panel.open) return;
        needsHistory = false;
        for (const row of saved.versions) {
          const open = button(
            row.targetId + ' · ' + row.asOf + ' · ' + row.version.slice(0, 12),
            () => {
              if (saving) return;
              const selected = ++sequence;
              result.replaceChildren();
              notice.textContent = '正在读取原快照…';
              void (async () => {
                try {
                  const response = await request<Saved>({
                    action: 'retirement-progress-read',
                    version: row.version
                  });
                  if (selected !== sequence || !panel.isConnected || !panel.open) return;
                  if (!response.persisted || response.record.version !== row.version) throw Error();
                  render(response.record.progress);
                  notice.textContent = '原保存快照（未重新计算）：' + row.version;
                } catch {
                  if (selected === sequence && panel.isConnected && panel.open)
                    notice.textContent = '历史快照不可读或授权已变化。';
                }
              })();
            }
          );
          versions.append(open);
        }
        notice.textContent = saved.versions.length
          ? '请选择原快照；后补资料不会覆盖旧结果。'
          : '没有已保存的试算。';
      } catch {
        if (current === sequence && panel.isConnected && panel.open)
          notice.textContent = '历史不可读或授权已变化。';
      }
    })();
  });
  panel.ontoggle = () => {
    if (panel.open) return;
    if (saving) {
      foldedDuringSave = true;
      editor.value = '';
      result.replaceChildren();
      versions.replaceChildren();
      return;
    }
    clear();
  };
  panel.append(
    element('summary', '养老目标复盘（手填试算）'),
    element('p', '输入明确的养老目标资料。家庭其他账户不会自动纳入；本次试算不入账。'),
    example,
    editor,
    run,
    cancel,
    notice,
    result,
    save,
    history,
    versions
  );
  return panel;
}
