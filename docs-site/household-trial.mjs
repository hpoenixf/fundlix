// Static markup; input values are deliberately unnamed and never part of a form.
import { CASH_FLOOR_MONTHS } from '../src/finance/cashfloor-core.mjs';

export const householdRoute = 'household-trial';

export function householdTrial(lang) {
  const t = (cn, en) => lang === 'zh' ? cn : en;
  const fields = [
    ['savings', t('每月计划储蓄（元）', 'Planned monthly savings (CNY)'), '3000'],
    ['months', t('暂停储蓄（月）', 'Months without saving'), '6'],
    ['expense', t('每月净支出（元）', 'Monthly net expenses (CNY)'), '9000'],
    ['reserve', t('可动用现金（元）', 'Available cash (CNY)'), '60000']
  ];
  const outputs = [
    ['missed',t('比原计划少存', 'Missed savings')],
    ['spent',t('需要的生活费', 'Living expenses needed')],
    ['remaining',t('剩余备用金', 'Cash remaining')],
    ['unfunded',t('尚缺生活费', 'Uncovered expenses')]
  ];
  return `<section class="section household" id="${householdRoute}" aria-labelledby="household-title">
    <div class="eyebrow">${t('浏览器试算 · 立即可用', 'Browser calculation · available now')}</div>
    <h2 id="household-title">${t('停存几个月，我的备用金还够用吗？', 'If I stop saving, will my cash buffer last?')}</h2>
    <p>${t('用自己的数字替换示例。少存的是没存入的钱，生活费才需要花掉备用金，二者不重复扣减。', 'Replace the sample numbers with your own. Missed savings are contributions you did not make; only living expenses draw down your cash reserve.')}</p>
    <p id="household-fallback">${t('试算需要 JavaScript。如未加载，仍可免安装查看下方的基金和储蓄示例。', 'The calculator needs JavaScript. If it cannot load, the fund and savings examples below still work without installation.')}</p>
    <div id="household-controls" hidden
      data-invalid="${t('请填写完整金额（非负，最多两位小数），月份须为 0 至 '+CASH_FLOOR_MONTHS+' 的整数。','Enter all amounts (nonnegative, at most two decimal places) and a whole month count from 0 to '+CASH_FLOOR_MONTHS+'.')}"
      data-funded="${t('按输入的净支出，备用金可覆盖这段时间。','Your cash covers the entered net expenses over this period.')}"
      data-shortage="${t('备用金不足以支付所填期间的全部净支出。','Your cash cannot cover all net expenses for this period.')}">
      <div class="household-fields" role="group" aria-labelledby="household-title" aria-describedby="household-assumptions">
        ${fields.map(([id,label,value])=>`<div><label for="household-${id}">${label}</label><input id="household-${id}" type="text" inputmode="${id === 'months' ? 'numeric' : 'decimal'}" maxlength="${id === 'months' ? 2 : 19}" spellcheck="false" autocomplete="off" value="${value}"></div>`).join('')}
      </div>
      <div class="household-results" role="status" aria-live="polite" aria-atomic="true">
        <dl>${outputs.map(([id,label])=>`<div><dt>${label}</dt><dd id="household-${id}">—</dd></div>`).join('')}</dl>
        <p id="household-status"></p>
      </div>
      <button type="button" class="button" id="household-reset">${t('重置为示例', 'Reset example')}</button>
      <p class="fine" id="household-assumptions">${t('假设未来 '+CASH_FLOOR_MONTHS+' 个月以内：净支出为扣除其他收入后需动用现金的生活费；每月金额不变，不再存钱，不计收益、通胀、税费或大额临时支出。', 'For the next '+CASH_FLOOR_MONTHS+' months at most: net expenses mean living costs after other income. Monthly amounts stay constant. No new deposits, returns, inflation, taxes or one-off expenses.')}</p>
    </div>
    <p class="fine">${t('输入在当前浏览器计算，不上传、不会创建账户记录或自动保存。刷新或重置恢复示例。不接证券账户，不是投资建议。', 'Your numbers are calculated in this browser, not uploaded, linked to an account or saved by Fundlix. Reload or reset to return to the example. No brokerage connection or investment advice.')}</p>
    <p>${t('这不是在线 Agent 会话。开源工作台的访客模式需要单独配置并邀请；尚未核实公共线上入口是否启用该模式或能注册。已有授权用户请使用自己的入口。想运行研究或长期计划，请','This is not a live Agent conversation. The open-source guest mode needs separate setup and invitations; public hosted access or registration is unverified. If you already have authorized access, use your own entry. To run research or longer-term plans,')} <a href="#try">${t('查看自部署方式','see the self-host options')}</a>${t('。','.')}</p>
    <p><a href="https://github.com/hpoenixf/fundlix/blob/main/docs/guest-mode.md">${t('访客模式的条件','Guest-mode requirements')}</a> · <a href="#retirement">${t('进一步核对停存对养老计划的影响','Explore the retirement savings example')} →</a> · <a href="#fund-vs-benchmark">${t('核对基金与基准的示例','Check the fund benchmark example')} →</a></p>
  </section>`;
}
