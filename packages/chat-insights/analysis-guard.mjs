// A separate one-shot DSH process owns this guard. It never changes the
// desktop host, QQ bridge presets, or their reply-control state.
export const name = 'chat-insights-no-tools';
export const inject = ['tools'];
export function apply(ctx) {
  ctx.tools.guard(() => '聊天分析任务只输出结构化结果，禁止调用任何工具。');
}
