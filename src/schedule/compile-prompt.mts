export const SCHEDULE_COMPILATION = 'owner-schedule-compiled@1';
export const SCHEDULE_COMPILATION_INSTRUCTIONS =
  'Now compile the original research requirement into one better reusable execution prompt, not an answer to it. ' +
  'Return only one JSON object with exact string fields schemaVersion, objective, focus, timeWindow, sources, report, evidence. ' +
  'schemaVersion must be owner-schedule-compiled@1. Preserve the user’s meaning and execution-relative time window; do not move the schedule, choose additional recipients, grant tools, or add unrelated finance topics. ' +
  'State which original authoritative sources should be preferred within already authorized tools; specify dated/source-linked report format and how to communicate insufficient evidence. If no external sources are requested, do not add them. ' +
  'Do not claim that a task has been saved. Do not include credentials, paths, account records or invented facts. No further tools or research now.';
type Fields = Record<string, unknown>;
const names = ['objective', 'focus', 'timeWindow', 'sources', 'report', 'evidence'] as const;
const labels = ['目标', '重点范围', '时间窗口', '来源要求', '报告格式', '证据与缺口处理'] as const;
function field(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value === value.trim() &&
    value.length > 0 &&
    value.length <= 600 &&
    !value.includes('\0') &&
    Buffer.byteLength(value) <= 1800 &&
    Buffer.from(value).toString() === value
  );
}

// The compiler's text is a proposed execution instruction, never authority or
// proof of a saved Watch. Only an exact structured answer is accepted.
export function compileSchedulePrompt(answer: unknown): string | null {
  if (typeof answer !== 'string' || Buffer.byteLength(answer) > 12000) return null;
  let value: unknown;
  try {
    value = JSON.parse(answer);
  } catch {
    return null;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Fields;
  if (
    Object.keys(row).sort().join(',') !==
      'evidence,focus,objective,report,schemaVersion,sources,timeWindow' ||
    row.schemaVersion !== SCHEDULE_COMPILATION ||
    names.some((name) => !field(row[name]))
  )
    return null;
  const prompt =
    names.map((name, i) => labels[i] + '：' + row[name]).join('\n') +
    '\n执行约束：以本次计划槽位及可信执行时间为准；遵循已授权的数据来源、工具和预算。' +
    '未核实资料标明缺口，不编造事实、引用或价格，不额外发送、追加收件人或改变计划。';
  return Buffer.byteLength(prompt) <= 12000 && prompt.length <= 3000 ? prompt : null;
}
