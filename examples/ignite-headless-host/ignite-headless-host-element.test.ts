import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { LOGISTICS_RUNTIME_STATUS_POLL_INTERVAL_MS } from './logistics-runtime-status';
import { paginateItems } from './logistics-view-model';
import {
  createLogisticsRuntimeGatewayServer,
  type LogisticsRuntimeGatewayServer,
} from './server-runtime-gateway';

async function waitFor(predicate: () => boolean, message: string): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (predicate()) {
      return;
    }

    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
  }

  throw new Error(message);
}

function normalizeText(value: string | null | undefined): string {
  return value?.replace(/\s+/g, ' ').trim() ?? '';
}

function compactText(value: string | null | undefined): string {
  return value?.replace(/\s+/g, '').trim() ?? '';
}

function countOccurrences(value: string, needle: string): number {
  return value.split(needle).length - 1;
}

describe('logistics view pagination', () => {
  it('normalizes paginated logistics lists', () => {
    const page = paginateItems(
      ['accepted', 'planned', 'scanned', 'packed', 'shipped', 'delivered'],
      1,
      5
    );

    expect(page).toEqual({
      canGoToNextPage: false,
      canGoToPreviousPage: true,
      items: ['delivered'],
      page: 1,
      pageCount: 2,
      total: 6,
    });

    expect(paginateItems(['accepted'], 20, 5)).toMatchObject({
      canGoToNextPage: false,
      canGoToPreviousPage: false,
      items: ['accepted'],
      page: 0,
      pageCount: 1,
      total: 1,
    });
  });
});

describe('ignite-headless-host element', () => {
  let gatewayServer: LogisticsRuntimeGatewayServer;
  let restUrl: string;

  beforeAll(async () => {
    gatewayServer = createLogisticsRuntimeGatewayServer({ lifecycleMode: 'manual' });
    await gatewayServer.start();
    const gatewayUrl = gatewayServer.getGatewayUrl();
    const rest = gatewayServer.getRestUrl();
    if (!gatewayUrl || !rest) throw new Error('Expected logistics gateway and REST URLs');
    restUrl = rest;
    vi.stubEnv('VITE_ACTOR_WEB_GATEWAY_URL', gatewayUrl);
    vi.stubEnv('VITE_ACTOR_WEB_REST_URL', restUrl);
    vi.stubGlobal('WebSocket', WebSocket);
  });

  afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    try {
      const { closeLogisticsBrowser } = await import('./logistics-browser-client');
      await closeLogisticsBrowser();
    } finally {
      await gatewayServer?.stop();
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  });

  it('renders live projections and releases element-owned resources across remounts', async () => {
    const { IGNITE_HEADLESS_HOST_ELEMENT_NAME } = await import('./ignite-headless-host-element');
    const { logisticsClient } = await import('./logistics-browser-client');
    const shipmentSource = logisticsClient.actors.shipment;
    const closeShipmentSource = vi.spyOn(shipmentSource, 'close');
    const setInterval = vi.spyOn(window, 'setInterval');
    const clearInterval = vi.spyOn(window, 'clearInterval');
    const element = document.createElement(IGNITE_HEADLESS_HOST_ELEMENT_NAME);
    document.body.appendChild(element);
    await waitFor(
      () => element.shadowRoot?.textContent?.includes('connected') ?? false,
      'Expected logistics element to connect to gateway'
    );
    const runtimeStatusElement = element.shadowRoot?.querySelector(
      'aw-logistics-runtime-status-panel'
    );
    await waitFor(
      () =>
        Boolean(
          runtimeStatusElement?.shadowRoot?.textContent?.includes('Runtime Operator Panel') &&
            runtimeStatusElement.shadowRoot.textContent.includes('manual') &&
            !runtimeStatusElement.shadowRoot.textContent.includes('Waiting for operator status.')
        ),
      'Expected runtime operator panel to load /runtime/status'
    );

    expect(element.shadowRoot?.textContent).toContain('Actor-Web Logistics Control Tower');
    expect(element.shadowRoot?.textContent).toContain('REST ingress');
    expect(runtimeStatusElement?.shadowRoot?.textContent).toContain('Service Worker Proof');
    expect(runtimeStatusElement?.shadowRoot?.textContent).toContain('Runtime Operator Panel');
    expect(runtimeStatusElement?.shadowRoot?.textContent).toContain('worker disconnected');
    expect(runtimeStatusElement?.shadowRoot?.textContent).toContain('Connected nodes');
    expect(runtimeStatusElement?.shadowRoot?.textContent).toContain('Duplicate drops');
    expect(runtimeStatusElement?.shadowRoot?.textContent).toContain('Provider idempotency errors');
    expect(runtimeStatusElement?.shadowRoot?.textContent).toContain('unavailable');
    const providerElement = element.shadowRoot?.querySelector('aw-logistics-provider-hq-source');
    await waitFor(
      () => providerElement?.shadowRoot?.textContent?.includes('Remote Provider HQ') ?? false,
      'Expected provider HQ source to render'
    );
    expect(providerElement?.shadowRoot?.textContent).toContain('Open Provider HQ Console');
    expect(providerElement?.shadowRoot?.textContent).toContain('Queue');
    const routingElement = element.shadowRoot?.querySelector('aw-logistics-routing-source');
    expect(routingElement?.shadowRoot?.textContent).toContain('Worker Routing Source');
    expect(routingElement?.shadowRoot?.textContent).toContain('worker-owned actor source');
    expect(element.shadowRoot?.textContent).toContain('Page 1 of 1');
    expect(element.shadowRoot?.textContent).not.toContain('In Transit');
    expect(element.shadowRoot?.textContent).toContain('Worker -> Server');
    expect(element.shadowRoot?.textContent).toContain('Gateway WebSocket projection');

    const root = element.shadowRoot;
    const input = root?.querySelector<HTMLInputElement>('input');
    const submitButton = root?.querySelector<HTMLButtonElement>('#create-shipment');
    const resetButton = Array.from(root?.querySelectorAll<HTMLButtonElement>('button') ?? []).find(
      (button) => button.textContent?.includes('Reset')
    );

    if (!root || !input || !submitButton || !resetButton) {
      throw new Error('Expected ignite-headless-host controls to be rendered.');
    }

    input.value = 'Denver hub';
    input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    submitButton.click();
    await waitFor(
      () => root.textContent?.includes('route-requested') ?? false,
      'Expected shipment command to update the gateway projection'
    );

    expect(root.textContent).toContain('route-requested');
    expect(root.textContent).toContain('Denver hub');
    expect(root.textContent).toContain('SHIPMENT_CREATED');
    expect(root.textContent).toContain('Server Runtime');
    expect(root.textContent).toContain('REST ingress + gateway WS');
    expect(root.textContent).toContain('connected');
    expect(root.textContent).toContain('Shipment actor');
    await waitFor(
      () =>
        Boolean(
          providerElement?.shadowRoot?.textContent?.includes('Denver hub') &&
            providerElement.shadowRoot.textContent.includes('route-requested')
        ),
      'Expected Provider HQ source to project the queued shipment'
    );

    await waitFor(
      () =>
        Array.from(root.querySelectorAll<HTMLButtonElement>('button')).some(
          (button) => button.textContent?.includes('Reset') && !button.disabled
        ),
      'Expected reset button to become enabled after shipment creation.'
    );
    const refreshedResetButton = Array.from(
      root.querySelectorAll<HTMLButtonElement>('button')
    ).find((button) => button.textContent?.includes('Reset') && !button.disabled);
    if (!refreshedResetButton) {
      throw new Error('Expected enabled reset button after shipment creation.');
    }

    const liveProjectionPanel = () =>
      Array.from(root.querySelectorAll<HTMLElement>('section.panel')).find((panel) =>
        panel.textContent?.includes('Live Shipment Projection')
      );
    const eventStreamPanel = () =>
      Array.from(root.querySelectorAll<HTMLElement>('section.panel')).find((panel) =>
        panel.textContent?.includes('Gateway Event Stream')
      );
    if (!liveProjectionPanel()) {
      throw new Error('Expected live shipment projection panel to render.');
    }
    if (!eventStreamPanel()) {
      throw new Error('Expected gateway event stream panel to render.');
    }
    const resetProjectionText = () => compactText(liveProjectionPanel()?.textContent);
    const eventStreamText = () => normalizeText(eventStreamPanel()?.textContent);

    refreshedResetButton.click();
    await waitFor(
      () =>
        Boolean(
          resetProjectionText().includes('Shipmentnone') &&
            resetProjectionText().includes('Destinationnone') &&
            resetProjectionText().includes('Carrierpending') &&
            resetProjectionText().includes('ETApending') &&
            resetProjectionText().includes('RouteNotespendingrouteplan')
        ),
      'Expected shipment reset to clear the live shipment projection'
    );

    expect(resetProjectionText()).toContain('Shipmentnone');
    expect(resetProjectionText()).toContain('Destinationnone');
    expect(countOccurrences(eventStreamText(), 'SHIPMENT_RESET')).toBe(1);

    const pollTimers = () =>
      setInterval.mock.calls.flatMap(([, delay], index) =>
        delay === LOGISTICS_RUNTIME_STATUS_POLL_INTERVAL_MS
          ? [setInterval.mock.results[index]?.value]
          : []
      );
    expect(pollTimers()).toHaveLength(1);
    element.remove();
    await vi.waitFor(() => expect(clearInterval).toHaveBeenCalledWith(pollTimers()[0]));
    expect(closeShipmentSource).not.toHaveBeenCalled();
    expect(shipmentSource.transportStatus().state).toBe('connected');

    // A fact emitted with no host mounted must not enter its in-memory event log.
    const eventWhileDetached = vi.fn();
    const unsubscribe = shipmentSource.subscribeEvent(eventWhileDetached);
    try {
      await shipmentSource.send({
        type: 'CREATE_SHIPMENT',
        shipmentId: 'shipment-detached',
        destination: 'Detached depot',
      });
      await vi.waitFor(() =>
        expect(eventWhileDetached).toHaveBeenCalledWith(
          expect.objectContaining({ type: 'SHIPMENT_CREATED', shipmentId: 'shipment-detached' })
        )
      );
    } finally {
      unsubscribe();
    }

    document.body.appendChild(element);
    await waitFor(
      () =>
        element.shadowRoot
          ?.querySelector('aw-logistics-runtime-status-panel')
          ?.shadowRoot?.textContent?.includes('worker disconnected') ?? false,
      'Expected the remounted operator panel to load fresh runtime status'
    );
    expect(pollTimers()).toHaveLength(2);
    await waitFor(
      () => resetProjectionText().includes('Detacheddepot'),
      'Expected the remounted host to project the still-connected shipment source'
    );
    expect(countOccurrences(eventStreamText(), 'SHIPMENT_CREATED')).toBe(1);

    await shipmentSource.send({ type: 'RESET_SHIPMENT' });
    await waitFor(
      () => countOccurrences(eventStreamText(), 'SHIPMENT_RESET') === 2,
      'Expected the remounted host to receive the new live event once'
    );
  });

  it('renders the separate provider HQ console page controller', async () => {
    await import('./provider-console');

    const element = document.createElement('aw-provider-console');
    document.body.appendChild(element);
    await waitFor(
      () => element.shadowRoot?.textContent?.includes('Provider scan console') ?? false,
      'Expected provider console to render'
    );

    expect(element.shadowRoot?.textContent).toContain('Remote Provider HQ');
    expect(element.shadowRoot?.textContent).toContain('Provider scan console');
    expect(element.shadowRoot?.textContent).toContain('Operating Mode');
    expect(element.shadowRoot?.textContent).toContain('Provider Queue');
    expect(element.shadowRoot?.textContent).toContain('Current Shipment');
    expect(element.shadowRoot?.textContent).toContain('select from queue');
    expect(element.shadowRoot?.textContent).toContain('Scan Label');
    expect(element.shadowRoot?.textContent).toContain('Report Return');

    expect(element.shadowRoot?.textContent).toContain('Next required signal');
  });
  it('shares events across mounted panels but pages locally without sending an actor command', async () => {
    const { IGNITE_HEADLESS_HOST_ELEMENT_NAME } = await import('./ignite-headless-host-element');
    const { logisticsClient } = await import('./logistics-browser-client');
    const mount = () =>
      document.body.appendChild(document.createElement(IGNITE_HEADLESS_HOST_ELEMENT_NAME));
    const eventPanel = (host: HTMLElement) =>
      Array.from(host.shadowRoot?.querySelectorAll('section.panel') ?? []).find((panel) =>
        panel.textContent?.includes('Gateway Event Stream')
      );
    const createdRows = (host: HTMLElement, shipmentId: string) =>
      Array.from(eventPanel(host)?.querySelectorAll('li') ?? []).filter(
        (row) =>
          row.textContent?.includes('SHIPMENT_CREATED') && row.textContent.includes(shipmentId)
      ).length;
    const connected = (host: HTMLElement) =>
      Boolean(host.shadowRoot?.querySelector('header .transport-connected'));
    const create = async (shipmentId: string) => {
      const response = await fetch(`${restUrl}/shipments`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ shipmentId, destination: 'Fixture warehouse' }),
      });
      expect(response.ok).toBe(true);
    };
    const left = mount();
    const right = mount();
    await waitFor(() => connected(left) && connected(right), 'Expected both panels to connect');

    await create('shared-panel-shipment');
    await waitFor(
      () => [left, right].every((host) => createdRows(host, 'shared-panel-shipment') > 0),
      'Expected the same creation event in both panels'
    );
    expect([left, right].map((host) => createdRows(host, 'shared-panel-shipment'))).toEqual([1, 1]);

    await create('paging-shipment-1');
    await create('paging-shipment-2');
    const nextButton = () =>
      eventPanel(left)?.querySelector<HTMLButtonElement>('.pager button:last-child');
    await waitFor(
      () => nextButton()?.disabled === false,
      'Expected an event log with a second page'
    );
    const send = vi.spyOn(logisticsClient.actors.shipment, 'send');
    try {
      nextButton()?.click();
      await waitFor(
        () => normalizeText(eventPanel(left)?.textContent).includes('Page 2 of'),
        'Expected the left panel to page locally'
      );
      expect(normalizeText(eventPanel(right)?.textContent)).toContain('Page 1 of');
      expect(send).not.toHaveBeenCalled();
    } finally {
      send.mockRestore();
    }
  });
});
