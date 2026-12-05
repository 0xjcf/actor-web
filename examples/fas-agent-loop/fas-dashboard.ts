import type { ClosableSource } from '@actor-web/runtime/browser';
import { igniteCore } from 'ignite-element/actor-web';
import type {
  FasTaskBoardCommand,
  FasTaskBoardContext,
  FasTaskDashboardView,
  FasTaskEvent,
  FasTaskResult,
  FasTaskSummary,
  SubmitFasTaskInput,
} from './fas-contract';
import { dashboardViewFromContext } from './fas-contract';

type TaskCommand = (input: SubmitFasTaskInput) => Promise<FasTaskResult<FasTaskSummary>>;

export type FasDashboardCommands = {
  readonly submitTask: TaskCommand;
  readonly runTask: TaskCommand;
};

export function createFasTaskDashboard(
  source: ClosableSource<FasTaskBoardContext, FasTaskBoardCommand, FasTaskEvent>,
  commands: FasDashboardCommands
) {
  return igniteCore({
    source,
    states: ({ context }): FasTaskDashboardView => dashboardViewFromContext(context),
    commands: () => commands,
  });
}
