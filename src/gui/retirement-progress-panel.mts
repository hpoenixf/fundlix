import { retirementProgressExample } from '../household/retirement-progress-example.mts';
import type { HouseholdRetirementProgressPreview } from '../household/retirement-progress-preview.mts';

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
  function invalidate(message: string) {
    sequence++;
    result.replaceChildren();
    notice.textContent = message;
  }
  function clear() {
    editor.value = '';
    invalidate('未保存，试算已清空。');
  }
  editor.oninput = () => invalidate('输入已修改，请重新复算。');
  const example = button('载入合成示例', () => {
    editor.value = JSON.stringify(retirementProgressExample(), null, 2);
    invalidate('已载入合成示例，不是您的家庭数据。');
  });
  const run = button('复算养老目标', () => {
    const current = ++sequence;
    result.replaceChildren();
    notice.textContent = '正在核对…';
    void (async () => {
      try {
        if (new TextEncoder().encode(editor.value).length > 16000) throw Error();
        const input: unknown = JSON.parse(editor.value);
        const response = await request<HouseholdRetirementProgressPreview>({
          action: 'retirement-progress-preview',
          input
        });
        if (current !== sequence || !panel.isConnected || !panel.open) return;
        if (response.persisted !== false) throw Error();
        const v = response.progress;
        result.append(
          element('h3', '本期养老目标差额'),
          element('p', money(v.attribution.differenceCents)),
          element('p', '未解释差额：' + money(v.attribution.unattributedCents)),
          element(
            'p',
            '恢复原计划：每月总存 ' + money(v.contributions.originalPlan.minimumMonthlySavingCents)
          ),
          element(
            'p',
            '达到养老需求：每月总存 ' +
              money(v.contributions.retirementNeed.minimumMonthlySavingCents)
          )
        );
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
                  ? cash.firstShortfall.date +
                    ' 首次不足 ' +
                    money(cash.firstShortfall.shortfallCents)
                  : cash.status === 'unknown'
                    ? '证据不足，未知'
                    : '仅在已核对月份内未见不足')
            )
          );
        }
        if (v.attribution.missing.length)
          result.append(element('p', '仍需核对：' + v.attribution.missing.join('、')));
        const detail = element('details');
        detail.append(
          element('summary', '查看证据和完整结果'),
          element('pre', JSON.stringify(v, null, 2))
        );
        result.append(detail);
        notice.textContent = '试算完成，未保存、不入账。';
      } catch {
        if (current !== sequence || !panel.isConnected || !panel.open) return;
        result.replaceChildren();
        notice.textContent = '试算未完成，请检查输入、资料范围和当前授权。';
      }
    })();
  });
  const cancel = button('取消并清空', () => {
    clear();
    panel.open = false;
  });
  panel.ontoggle = () => {
    if (!panel.open) clear();
  };
  panel.append(
    element('summary', '养老目标复盘（手填，只读）'),
    element('p', '输入明确的养老目标资料。家庭其他账户不会自动纳入；本次试算不入账。'),
    example,
    editor,
    run,
    cancel,
    notice,
    result
  );
  return panel;
}
