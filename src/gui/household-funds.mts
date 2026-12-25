import type { FundsBoard } from '../household/funds-allocation.mts';
import { householdMoney } from './household-entry.mts';

type Request = <T>(body: unknown) => Promise<T>;
const make = <K extends keyof HTMLElementTagNameMap>(tag: K, text?: string) => {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  return e;
};
const button = (title: string, run: () => void) => {
  const b = make('button', title);
  b.type = 'button';
  b.className = 'secondary';
  b.onclick = run;
  return b;
};
const select = (aria: string, choices: readonly string[], value?: string) => {
  const s = make('select');
  s.setAttribute('aria-label', aria);
  for (const item of choices) s.add(new Option(item, item));
  if (value) s.value = value;
  return s;
};
const labelled = (label: string, input: HTMLElement) => {
  const e = make('label', label);
  e.append(input);
  return e;
};

const descriptions: Record<string, string> = {
  活钱: '近期备用和生活开销 · 例如一年内',
  稳健: '中期家庭目标 · 例如一至五年',
  长期: '长远目标 · 例如五年以上',
  未分类: '需要你选择用途，暂不计入三笔钱'
};

export function householdFunds(request: Request) {
  const outer = make('details');
  outer.className = 'wealth-example';
  const area = make('div');
  const notice = make('p');
  notice.setAttribute('role', 'status');
  outer.append(
    make('summary', '三笔钱管理'),
    make('p', '按钱的用途分类，而非另开三套账。时间只作参考，不代表风险等级或收益承诺。'),
    area,
    notice
  );
  let board: FundsBoard | null = null,
    busy = false,
    member = '所有成员',
    purpose = '全部用途';
  async function perform(task: () => Promise<void>) {
    if (busy) return;
    busy = true;
    area.inert = true;
    try {
      await task();
    } catch {
      notice.textContent = '无法读取或保存，资料可能已变更。请刷新后再试。';
      area.append(button('重新读取', () => void perform(load)));
    } finally {
      busy = false;
      area.inert = false;
    }
  }
  async function load() {
    board = await request<FundsBoard>({ action: 'funds-board' });
    render();
  }
  function render() {
    if (!board) return;
    const current = board;
    notice.textContent = '';
    const members = ['所有成员', ...current.byMember.map((m) => m.member)];
    const filter = select('家庭成员筛选', members, member);
    filter.onchange = () => {
      member = filter.value;
      render();
    };
    const totals = current.byMember.find((m) => m.member === member)?.totals ?? current.groupTotals;
    area.replaceChildren(
      labelled('家庭成员（仅筛选）', filter),
      make(
        'p',
        '现金摘要：' +
          (current.manualAsOf ?? '未提供') +
          '；授权持仓：' +
          (current.portfolioAsOf ?? '未提供')
      ),
      make('p', '金额只反映当前已确认、可读记录，不是家庭全部资产。不同来源日期可能不同。')
    );
    if (current.overlap.length)
      area.append(
        make(
          'p',
          '存在账内外重叠账户 ' + current.overlap.length + ' 个；待核对，重叠金额不计入任何组。'
        )
      );
    if (current.partial) area.append(make('small', '有未覆盖资产、不同日期或未知估值。'));
    const grid = make('div');
    grid.className = 'wealth-grid';
    for (const t of totals) {
      const card = make('section');
      card.className = 'wealth-summary';
      card.append(
        make('h4', t.group),
        make('p', descriptions[t.group]),
        make('p', t.count ? '已知 ' + householdMoney(t.knownCents) : '还没有归入的资产'),
        make('small', t.count + ' 项' + (t.missing ? ' · ' + t.missing + ' 项金额待核对' : ''))
      );
      grid.append(card);
    }
    area.append(grid);
    if (!current.assets.length) {
      area.append(
        make('p', '暂无可归类资产。请先确认家庭账本余额或接入已有持仓。不会自动新增资金。')
      );
      return;
    }
    const purposes = select(
      '资金用途筛选',
      ['全部用途', ...current.groupTotals.map((t) => t.group)],
      purpose
    );
    purposes.onchange = () => {
      purpose = purposes.value;
      render();
    };
    area.append(labelled('资产清单 · 用途筛选', purposes));
    const list = make('div');
    for (const a of current.assets.filter(
      (a) =>
        (member === '所有成员' || a.member === member) &&
        (purpose === '全部用途' || a.group === purpose)
    )) {
      const row = make('details');
      row.className = 'wealth-example';
      row.append(
        make('summary', a.label + ' · ' + householdMoney(a.cents)),
        make('p', a.asOf + ' · ' + a.group + ' · ' + a.member)
      );
      const form = make('form');
      form.className = 'wealth-form';
      const grid = make('div');
      grid.className = 'wealth-grid';
      const group = select(
        '资金用途 ' + a.label,
        current.groupTotals.map((t) => t.group),
        a.group
      );
      const owner = select('归属代号 ' + a.label, members.slice(1), a.member);
      const save = make('button', '保存归类');
      save.type = 'submit';
      grid.append(labelled('资金用途', group), labelled('归属代号（不改变权限）', owner));
      form.append(grid, save);
      form.onsubmit = (e) => {
        e.preventDefault();
        void perform(async () => {
          await request({
            action: 'assign-fund',
            snapshot: current.snapshot,
            key: a.key,
            previous: a.revision,
            group: group.value,
            member: owner.value
          });
          await load();
          notice.textContent = '已保存归类，未改资产金额。';
        });
      };
      row.append(form);
      list.append(row);
    }
    if (!list.childElementCount) list.append(make('p', '当前筛选条件没有已登记资产。'));
    area.append(list);
  }
  outer.ontoggle = () => {
    if (outer.open && !board) void perform(load);
  };
  return outer;
}
