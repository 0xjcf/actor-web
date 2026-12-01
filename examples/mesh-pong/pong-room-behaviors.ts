import { defineBehavior } from '@actor-web/runtime/browser';
import {
  createInitialPongRoom,
  type PongRoomCommand,
  type PongRoomEvent,
  reducePongRoom,
} from './pong-room-contract';

export const roomBehavior = defineBehavior<PongRoomCommand, PongRoomEvent>()
  .withContext(createInitialPongRoom('mesh-pong-room'))
  .onMessage(({ message, context }) => {
    const transition = reducePongRoom(context, message);
    return {
      context: transition.state,
      reply: transition.result,
      emit: [...transition.events],
    };
  })
  .build();
