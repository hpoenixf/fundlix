import type { AnswerTarget, WorkspaceFeedback } from '../feedback/workspace.mts';
import { answerControl, type AnswerIcon } from './answer-controls.mts';

const choices = [
  [5, '有帮助', 'thumb-up'],
  [3, '一般', 'neutral'],
  [1, '没帮助', 'thumb-down']
] as const;
type Rating = (typeof choices)[number][0] | null;

const observers = new WeakMap<HTMLElement, IntersectionObserver>();
export function disposeAnswerFeedback(panel: HTMLElement) {
  observers.get(panel)?.disconnect();
  observers.delete(panel);
}

export function answerFeedback(
  target: AnswerTarget,
  request: (change?: WorkspaceFeedback) => Promise<Response>
) {
  const panel = document.createElement('div');
  panel.className = 'answer-feedback';
  panel.setAttribute('role', 'group');
  panel.setAttribute('aria-label', '评价这条回答');
  const actions = document.createElement('div');
  actions.className = 'answer-feedback-actions';
  const status = document.createElement('span');
  status.className = 'answer-feedback-status visually-hidden';
  status.setAttribute('role', 'status');
  const retry = document.createElement('button');
  retry.type = 'button';
  retry.className = 'secondary answer-feedback-retry';
  retry.textContent = '重新读取';
  retry.hidden = true;
  panel.append(actions, status, retry);
  let pending = false;
  let retired = false;
  let value: WorkspaceFeedback | undefined;
  const buttons = new Map<Rating, HTMLButtonElement>();

  function state(text: string, visible: boolean) {
    status.textContent = text;
    status.className = 'answer-feedback-status' + (visible ? '' : ' visually-hidden');
  }
  function control(rating: Rating, label: string, icon: AnswerIcon) {
    const button = answerControl(document.createElement('button'), icon, label);
    button.type = 'button';
    if (rating !== null) button.setAttribute('aria-pressed', 'false');
    else button.hidden = true;
    button.addEventListener('click', () => void choose(rating));
    buttons.set(rating, button);
    actions.append(button);
  }
  for (const [rating, label, icon] of choices) control(rating, label, icon);
  control(null, '撤回评价', 'undo');

  function sync() {
    panel.setAttribute('aria-busy', String(pending));
    for (const [rating, button] of buttons) {
      const selected = value?.rating === rating;
      if (rating !== null) button.setAttribute('aria-pressed', String(selected));
      else button.hidden = value?.rating == null;
      // An unknown write can only be resolved by an explicit read, not resend.
      button.disabled = retired || pending || (!value && !retry.hidden) || selected;
    }
  }
  async function load(change?: WorkspaceFeedback) {
    if (pending) return false;
    disposeAnswerFeedback(panel);
    pending = true;
    retry.hidden = true;
    sync();
    state(change ? '正在保存评价…' : '正在读取评价…', Boolean(change));
    try {
      const response = await request(change);
      if (response.status === 412 || response.status === 401 || response.status === 404) {
        value = undefined;
        retired = true;
        state('账号或会话已变化，请重新打开原回答。', true);
        return false;
      }
      if (response.status === 409) {
        value = undefined;
        retry.hidden = false;
        state('回答或评价已更新，请重新核对后再评价。', true);
        return false;
      }
      if (!response.ok) throw new Error();
      const result: WorkspaceFeedback = await response.json();
      if (result.revision !== target.revision || result.bodySha256 !== target.bodySha256) {
        value = undefined;
        retired = true;
        state('原回答已更新，请刷新会话后再评价。', true);
        return false;
      }
      if (
        !Number.isSafeInteger(result.version) ||
        result.version < 0 ||
        (result.rating !== null && !choices.some(([rating]) => rating === result.rating))
      )
        throw new Error();
      value = result;
      state(
        value.rating === null
          ? value.version
            ? '评价已撤回。'
            : '还没有评价。'
          : '已保存：' + choices.find(([rating]) => rating === value!.rating)![1] + '。',
        Boolean(value.version)
      );
      return true;
    } catch {
      value = undefined;
      state(change ? '保存结果未知，请重新读取评价。' : '暂时无法读取评价。', true);
      retry.hidden = false;
      return false;
    } finally {
      pending = false;
      sync();
    }
  }
  async function choose(rating: Rating) {
    if (retired || pending || !retry.hidden || !panel.isConnected) return;
    if (!value && !(await load())) return;
    if (!value || value.rating === rating || !panel.isConnected) return;
    await load({ ...target, version: value.version, rating });
  }
  retry.addEventListener('click', () => void load());
  // Read only feedback that actually enters the reading viewport. A long
  // history must not cause a burst of reads or re-submit an old rating.
  if (typeof IntersectionObserver !== 'undefined') {
    const observer = new IntersectionObserver((entries) => {
      if (!panel.isConnected) {
        disposeAnswerFeedback(panel);
        return;
      }
      if (entries.some((entry) => entry.isIntersecting)) void load();
    });
    observers.set(panel, observer);
    observer.observe(panel);
  }
  return panel;
}
