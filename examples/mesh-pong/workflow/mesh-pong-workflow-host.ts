import type { PongMatchMode } from '../pong-contract';
import { projectMeshPongWorkflow } from './mesh-pong-workflow-core';
import type { MeshPongWorkflowRendererPort } from './mesh-pong-workflow-ports';
import type { MeshPongWorkflowSource } from './mesh-pong-workflow-source';

/** Imperative shell: owns subscriptions and rendering, never workflow decisions. */
export function mountMeshPongWorkflowHost(
  source: MeshPongWorkflowSource,
  renderer: MeshPongWorkflowRendererPort,
  getMode?: () => PongMatchMode
): () => void {
  return source.subscribe((snapshot) => {
    renderer.render(projectMeshPongWorkflow(snapshot.context, getMode?.()));
  });
}
