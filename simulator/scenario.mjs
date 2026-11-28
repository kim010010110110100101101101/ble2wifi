export function scenarioOptions(input = {}) {
  const options = { mode: 'rules', initialState: 'start', loop: false, retry: 'advance', ...input };
  if (!['rules', 'sequence'].includes(options.mode) || !['advance', 'repeat'].includes(options.retry) ||
      typeof options.loop !== 'boolean' || typeof options.initialState !== 'string' || !options.initialState || options.initialState.length > 64) {
    throw new Error('场景模式、初始状态、循环或重试设置无效');
  }
  return options;
}

export function createScenario(entries, input) {
  const options = scenarioOptions(input);
  let cursor = 0;
  let state = options.initialState;
  return {
    get step() { return cursor; },
    get state() { return state; },
    handle(body, prepare = () => {}) {
      const restart = options.mode === 'sequence' && options.loop && cursor >= entries.length;
      const step = restart ? 0 : cursor;
      const currentState = restart ? options.initialState : state;
      const candidates = options.mode === 'sequence' ? entries.slice(step, step + 1) : entries;
      const entry = candidates.find((candidate) => (!candidate.when || candidate.when === currentState) && candidate.matches(body));
      if (!entry) return { error: options.mode === 'sequence' ? '指令体与当前步骤不匹配' : '指令体未命中当前状态的规则',
        expected: options.mode === 'sequence' ? entries[step]?.name : undefined, step, state };
      const result = { name: entry.name, values: entry.values, delayMs: entry.delayMs ?? 0,
        step, previousState: currentState, state: entry.nextState ?? currentState };
      prepare(result);
      state = result.state;
      cursor = step + 1;
      return result;
    },
  };
}
