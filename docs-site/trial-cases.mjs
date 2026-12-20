// Browsable trial inputs; no model, credentials, or market request at render time.
export const cases = {
  zh: [
    ['fund-vs-benchmark', '基金涨了，为什么还跑输指数？', '基金赚了 3%，基准却涨了 8%。先核对比的是不是同一回事。'],
    ['csi300-vs-star50', '沪深300和科创50，怎么比才公平？', '同样涨 20%，过程可以完全不同。用三年合成路径看最大回撤。'],
    ['fund-holdings-overlap', '买了两只基金，还是买重了？', '用 A、B 两个虚构持仓算重合度，看看两只基金有多像。'],
    ['csi300-etf-fees', '一只沪深300 ETF 的管理费在哪看？', '打开上交所公开文件，分清管理费和托管费。']
  ],
  en: [
    ['fund-vs-benchmark', 'My fund went up. Why did it lag the index?', 'The fund gained 3%, but the benchmark gained 8%. Start by checking what the two figures measure.'],
    ['csi300-vs-star50', 'How do you compare the CSI 300 and STAR 50 fairly?', 'Two paths can both gain 20% while falling very differently along the way. See a synthetic three-year example.'],
    ['fund-holdings-overlap', 'Do my two funds own the same things?', 'Measure overlap using two fictional holdings and see how much exposure is shared.'],
    ['csi300-etf-fees', 'Where is a CSI 300 ETF’s management fee listed?', 'Open the Shanghai Stock Exchange disclosure and distinguish management from custody fees.']
  ]
};
export const trialRoute = cases.en[0][0];

// Values from the two public synthetic ETF snapshots shipped with this repository.
// Compare at 2026-10-01 through 2026-10-31. Alpha stands in for a benchmark only in the exercise.
export const examples = {
  dates: ['2026-10-01', '2026-10-31'],
  paths: [[100, 110, 99, 120], [100, 125, 100, 120]]
};
export function samplePathMetrics(values) {
  let peak = values[0];
  let drawdown = 0;
  for (const value of values) {
    peak = Math.max(peak, value);
    drawdown = Math.max(drawdown, (peak - value) / peak);
  }
  return {
    total: (values.at(-1) - values[0]) / values[0],
    drawdown
  };
}

// Transcribed two facts from the manager's issued product summary at SSE, not a live query.
export const csi300Fees = {
  name: '华泰柏瑞沪深300ETF',
  formalName: '华泰柏瑞沪深300交易型开放式指数证券投资基金',
  ticker: '510300',
  date: '2026-11-24',
  page: 3,
  source: 'https://www.sse.com.cn/disclosure/fund/announcement/c/new/2026-11-24/510300_20261124_2XJH.pdf#page=3',
  management: '0.15%',
  custody: '0.05%'
};
export const indexSources = {
  csi: 'https://oss-ch.csindex.com.cn/static/html/csindex/public/uploads/indices/detail/files/zh_CN/000300_Index_Methodology_cn.pdf#page=1',
  star: 'https://www.sse.com.cn/market/sseindex/indexlist/basic/index.shtml?COMPANY_CODE=000688&INDEX_Code=000688&type=1'
};
