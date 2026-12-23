import { createTaskTime } from '../runtime/temporal.mts';
import type { FrozenTask } from './contracts.mts';

// Use only the newest question. A timestamp in history or the host's own instructions
// must not change otherwise identical, time-independent requests.
export function needsOwnerDate(question: string) {
  const request = question.normalize('NFKC');
  return (
    /今天|今日|今早|今晨|今晚|今夜|昨天|昨日|昨晚|昨夜|明天|明日|前天|后天|本周|上周|下周|本月|上月|下月|今年|去年|明年|近期|近日|最近|最新|实时|目前|此刻|截至现在|\b(?:today|tonight|yesterday|tomorrow|currently|recently|recent|latest|current|right now|as of now|at the moment|(?:this|last|next) (?:week|month|quarter|year))\b/iu.test(
      request
    ) ||
    // Bare “now” can be an instruction transition (“now explain…”). Recognize
    // it for an explicit market observation question, not every occurrence.
    /(?:现在|当前|眼下)[^。!?\n]{0,32}(?:行情|报价|价|净值|汇率|利率|涨跌|收盘|盘中|走势|成交量)(?:(?:如何|怎样|怎么样|是多少|多少|呢)[。!?]?|\?)\s*$/u.test(
      request
    ) ||
    /\b(?:market|price|quote|index|nav|yield|exchange rate)\b[^.!?\n]{0,80}\bnow\s*\?/iu.test(
      request
    )
  );
}

// A clock is context, not a market-data/connector permission. Only new direct owner
// admissions call this. The queued task, not a worker's wall clock, owns retries.
export function freezeOwnerClock(
  prior: Pick<FrozenTask, 'taskTime'> | undefined,
  zone = process.env.FUNDLIX_OWNER_TIME_ZONE || process.env.TZ || 'UTC',
  anchorInstant?: string
) {
  if (prior) return prior.taskTime ? { taskTime: prior.taskTime } : {};
  return { taskTime: createTaskTime({ timeZone: zone, anchorInstant }) };
}

export function ownerEvidenceGuidance(definition: Pick<FrozenTask, 'config' | 'ownerData'>) {
  const c = definition.config.ownerConnectivity;
  return (
    '\nUse the trusted task-local date for relative dates. Never ask the owner to supply today’s date. Honor an explicit requested date; a calendar date does not prove a trading session, an intraday quote, or the latest close. Verify the observation date, session and covered venues in the original body or structured data. A headline, publication date or retrieval time does not turn an earlier close, a midday update or a partial market into today’s full-market close.' +
    (definition.ownerData
      ? ' A catalog listing or description is metadata, not an observation. Query a matching model-readable source for the requested instrument, metric and date. Do not query an unrelated series or an owner-only source. Label any supported proxy, its observed date and basis; it is not the index, the market or its breadth.'
      : '') +
    (c?.web && c.search === 'exa-public-preview'
      ? ' When a public factual request lacks a matching observation, try an authorized free public search and read a relevant original once within the existing limits before answering. Use only public keywords; never send private holdings, account details, documents or conversation history. Honor an offline-only request. Search snippets and links are not observations.'
      : c?.web
        ? ' For a public evidence gap, read a known authorized public original if available; do not invent a URL or perform unauthorized search.'
        : '') +
    ' Do not add a paid provider or use a failed free search as permission for a paid fallback. Without a verified observation or original, name the missing evidence and distinguish the last supported close from an unavailable live value. Never fabricate a quote or claim a search or read that did not occur.'
  );
}
