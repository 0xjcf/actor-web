import { parse } from '@actor-web/runtime';
import { logisticsClient } from './logistics-browser-client';
import { createInitialShipmentContext, type ShipmentCommand } from './logistics-contract';
import { type LogisticsEventLog, paginateItems, projectEventLogItem } from './logistics-view-model';

export const SHIPMENT_PANEL_PAGE_SIZE = 5;

type PanelList = 'timeline' | 'events';
type PanelCommand =
  | Extract<ShipmentCommand, { type: 'CREATE_SHIPMENT' | 'RESET_SHIPMENT' }>
  | { type: 'PAGE_LIST'; list: PanelList; delta: -1 | 1 }
  | { type: 'RESET_PAGES' };

// The page owns the gateway. Mounted panels share one event subscription, not their pages.
const shipment = logisticsClient.actors.shipment;
const shipmentActorId = parse(shipment.address).id;
const eventListeners = new Set<() => void>();
let events: readonly LogisticsEventLog[] = [];
let stopEvents: (() => void) | undefined;

export function createShipmentPanelSource() {
  const pages = { timeline: 0, events: 0 };
  const panelListeners = new Set<() => void>();
  const cleanups = new Set<() => void>();
  function snapshot() {
    const current = shipment.snapshot();
    const shipmentContext = current.context ?? createInitialShipmentContext();
    pages.timeline = paginateItems(
      shipmentContext.timeline,
      pages.timeline,
      SHIPMENT_PANEL_PAGE_SIZE
    ).page;
    pages.events = paginateItems(events, pages.events, SHIPMENT_PANEL_PAGE_SIZE).page;
    const context = {
      shipment: shipmentContext,
      events,
      timelinePage: pages.timeline,
      eventLogPage: pages.events,
    };
    return { ...current, context, toJSON: () => ({ ...current.toJSON(), context }) };
  }

  return {
    address: shipment.address,
    snapshot,
    subscribe(listener: (value: ReturnType<typeof snapshot>) => void) {
      const notify = () => listener(snapshot());
      const unsubscribeShipment = shipment.subscribe(notify);
      panelListeners.add(notify);
      eventListeners.add(notify);
      stopEvents ??= shipment.subscribeEvent((event) => {
        events = [projectEventLogItem(event, shipmentActorId), ...events];
        for (const listener of eventListeners) listener();
      });
      const cleanup = () => {
        if (!cleanups.delete(cleanup)) return;
        unsubscribeShipment();
        panelListeners.delete(notify);
        eventListeners.delete(notify);
        if (!eventListeners.size) {
          stopEvents?.();
          stopEvents = undefined;
        }
      };
      cleanups.add(cleanup);
      return cleanup;
    },
    transportStatus: shipment.transportStatus,
    subscribeTransportStatus: shipment.subscribeTransportStatus,
    async send(command: PanelCommand) {
      switch (command.type) {
        case 'PAGE_LIST':
          pages[command.list] += command.delta;
          break;
        case 'RESET_PAGES':
          pages.timeline = 0;
          pages.events = 0;
          break;
        default:
          return shipment.send(command);
      }
      for (const listener of panelListeners) listener();
    },
    close() {
      for (const cleanup of cleanups) cleanup();
    },
  };
}
