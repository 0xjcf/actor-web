import { bindSpec, trackResult } from './bound-spec.js';
import type { AgentValidationCheckReporter } from './trace.js';

type ExampleJson =
  | null
  | boolean
  | number
  | string
  | readonly ExampleJson[]
  | { readonly [key: string]: ExampleJson };

/** A synthetic argument/result pair, not an observation from a running session. */
export interface AgentToolExample {
  readonly input: Readonly<Record<string, ExampleJson>>;
  readonly result: ExampleJson;
}

/** Describes a requested tool; only the host can grant and execute it. */
export interface AgentToolDeclaration {
  readonly name: string;
  readonly description: string;
  readonly parameters: Record<string, unknown>;
  readonly examples?: readonly AgentToolExample[];
}

interface AgentMethod<Purpose extends string> {
  readonly purpose: Purpose;
  readonly systemPrompt: string;
  readonly tools: readonly AgentToolDeclaration[];
}

export interface AgentRunRequest<Task, Purpose extends string = string>
  extends AgentMethod<Purpose> {
  readonly task: Task;
  readonly signal: AbortSignal;
}

/** Run one complete assignment and return raw output, independently of how it is hosted. */
export interface AgentRunner<Task, Purpose extends string = string> {
  readonly run: (request: AgentRunRequest<Task, Purpose>) => Promise<string>;
}

/** Flat assignment data; `signal` is reserved for cancellation, not task content. */
export type AgentContext<Task> = Task & { readonly signal: AbortSignal };

export interface FocusedAgent<Content, Task, Purpose extends string = string>
  extends AgentMethod<Purpose> {
  start(context: AgentContext<Task>): { readonly result: Promise<Content> };
}

/** Can also validate text already produced by a session, without starting another run. */
export interface AgentOutput<Content, Task> {
  readonly instructions?: string;
  /** The host may supply a reporter for non-sensitive validation diagnostics. */
  readonly parse: (raw: string, task: Task, reportCheck?: AgentValidationCheckReporter) => Content;
}

export type AgentSpec<Content, Task, Purpose extends string = string> = AgentMethod<Purpose> &
  (
    | { readonly output: AgentOutput<Content, Task>; readonly parse?: never }
    | { readonly parse: (raw: string, task: Task) => Content; readonly output?: never }
  );

/** Bind a method to a host runner. No actor, session, retry or tool grant is created here. */
export function createAgent<Content, Task extends object, Purpose extends string>(
  runner: AgentRunner<Task, NoInfer<Purpose>>,
  spec: AgentSpec<Content, Task, Purpose>
): FocusedAgent<Content, Task, Purpose> {
  const { method, request: makeRequest, parse } = bindSpec(spec);
  async function execute(context: AgentContext<Task>) {
    const request = makeRequest(context);
    const { task } = request;
    const raw = await runner.run(request);
    return parse(raw, task);
  }
  return {
    ...method,
    start(context) {
      return { result: trackResult(execute(context)) };
    },
  };
}
