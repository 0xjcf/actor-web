import type { AgentContext, AgentOutput, AgentRunRequest, AgentSpec } from './portable.js';

/** Private binding shared by the portable and built-in factories. */
export function bindSpec<Content, Task extends object, Purpose extends string>(
  spec: AgentSpec<Content, Task, Purpose>
) {
  const { purpose, tools, systemPrompt, output } = spec;
  const method = {
    purpose,
    tools,
    systemPrompt: output?.instructions ? `${systemPrompt}\n${output.instructions}` : systemPrompt,
  };
  const parseOutput: AgentOutput<Content, Task>['parse'] = output
    ? output.parse.bind(output)
    : spec.parse;
  return {
    method,
    parse: output ? parseOutput : (raw: string, task: Task) => parseOutput(raw, task),
    request({ signal, ...assignment }: AgentContext<Task>): AgentRunRequest<Task, Purpose> {
      // TypeScript cannot reconstruct Task after removing the reserved signal.
      return { ...method, task: assignment as Task, signal };
    },
  };
}

/** A host may inspect the handle before awaiting the caller's (still rejected) result. */
export function trackResult<T>(result: Promise<T>): Promise<T> {
  void result.catch(() => {});
  return result;
}
