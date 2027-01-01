export const privateHoldingIntent = (q: string) =>
  /(?:我|个人|账户|账号).*持仓|(?:查询|查看|列出|对比|比较|删除|修改|更新|调整|清空|确认|导入|恢复)\s*持仓|(?:账户|账号|我买了|我有哪些|我持有|我有|我的|我都有哪些).*?(?:基金|持仓)|^(?:查(?:询|看)?|列出|对比|比较)?[\d\s年月日上个末底昨天与和到至、-]*持仓|我的投资组合|确认刚才那份|把它换掉|my (?:portfolio|holdings|funds)(?![a-z0-9_-])/i.test(
    q.trim()
  );

// A narrowly worded request to remember a self-reported investment name is
// not an instruction to access or change actual private portfolio records.
// This is a routing distinction only; the server must still acquire a real
// conversation capture grant. Other requests keep the existing local guard.
export function explicitInvestmentMemory(q: string) {
  const text = q.trim();
  const value =
    /^(?:请(?:你)?(?:帮我)?记住|帮我记(?:住|下来))[:：，, ]*我(?:买了|买过|购买了|投资了|喜欢|更喜欢|偏好)([\p{L}\p{M}\p{N}·()（） ._-]{1,100})[。！!]?$/u.exec(
      text
    )?.[1] ??
    /^我(?:买了|买过|购买了|投资了|喜欢|更喜欢|偏好)([\p{L}\p{M}\p{N}·()（） ._-]{1,100})[，,。 ]+(?:请(?:你)?(?:帮我)?记住|帮我记(?:住|下来))[。！!]?$/u.exec(
      text
    )?.[1];
  return (
    !!value &&
    !/(?:账户|账号|持仓|余额|交易|成交|成本|净值|金额|数量|份额|收益|银行卡|密码|密钥|验证码|证件|住址|查询|查看|列出|对比|比较|删除|修改|更新|调整|清空|确认|导入|恢复|多少钱|多少|什么|哪些|哪只|是否|然后|并且|同时|帮我|告诉我|需要|[0-9]{6,}|[0-9][0-9.]*\s*(?:元|万元|美元|港元|股|份|手|USD|EUR|CNY|HKD))/iu.test(
      value
    )
  );
}

// Exact autobiographical questions ask about a previously shared memory, not
// account holdings. Keep the match anchored: compound requests and actual
// financial records stay in the private portfolio lane.
export function selfReportPurchaseQuestion(question: string) {
  const text = question
    .normalize('NFKC')
    .trim()
    .replace(/[?？。]+$/, '');
  return (
    /^(?:(?:请告诉我[，, ]*)?我(?:以前|曾经|之前)?|我(?:以前|曾经|之前)告诉过你我|你(?:还)?记得我)(?:买了|买过|购买了|投资了)(?:什么(?:基金)?|哪些(?:基金)?|哪只(?:基金)?|哪种(?:基金)?)$/u.test(
      text
    ) || /^what did i (?:buy|purchase)(?: before)?$/i.test(text)
  );
}

// A compound request combining autobiographical memory and a separate
// actual-holdings clause is neither an exact recall nor a pure ledger read.
// Only split explicit clause boundaries; keep the existing anchored matchers.
export function mixedInvestmentIntent(question: string) {
  const clauses = question
    .normalize('NFKC')
    .split(/[,;。！？!?]+|并且|并|同时|然后|接着|以及|\b(?:and|then)\b/iu)
    .map((part) => part.trim())
    .filter(Boolean);
  const memory = (part: string) =>
    explicitInvestmentMemory(part) ||
    selfReportPurchaseQuestion(part.replace(/^(?:请)?告诉我[，, ]*/u, ''));
  const holdings = (part: string) =>
    !memory(part) &&
    (privateHoldingIntent(part) ||
      /^(?:请)?(?:查询|查看|列出|对比|比较)[^。！？!?]{0,20}持仓[。！？!?]?$/u.test(part));
  return clauses.some(memory) && clauses.some(holdings);
}
