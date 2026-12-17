export const name = 'dsh-xixi-bot-smoke-tools';
export const inject = ['tools'];

export function apply(ctx) {
  ctx.tools.register({
    name: 'personal_bot_smoke_ping',
    description: 'Smoke-test tool for the integration fixture.',
    parameters: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    execute: async () => ({ content: [{ type: 'text', text: 'pong' }] }),
  });
  console.log('[dsh-xixi-bot-smoke] tools applied');
}
