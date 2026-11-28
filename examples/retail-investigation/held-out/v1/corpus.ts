import type { Assessment, Packet, Source } from '../../evidence.js';

/** Bump when cases, packets, or labels change. Prompts and scripted strategies must not import this module. */
export const heldOutCorpusId = 'retail-investigation-held-out';
export const heldOutCorpusRevision = '1';

export const heldOutScope = {
  productId: 'P118',
  storeId: 'S014',
  startDate: '2025-06-10',
  endDate: '2025-06-12',
} as const;

export const heldOutCaseIds = [
  'shelf-tag',
  'cloudburst',
  'tag-and-rain',
  'closed-ledger',
  'quiet-week',
] as const;
export type HeldOutCaseId = (typeof heldOutCaseIds)[number];

export type HeldOutLabel = {
  status: Assessment['status'];
  kinds: readonly Assessment['findings'][number]['kind'][];
};

const dates = ['2025-06-10', '2025-06-11', '2025-06-12'] as const;
const spikeDate = dates[2];
const priorUnits = 40;
const spikeUnits = 90;

type Campaign = { campaignId: string; discountPercent: number; audience: string };
type Shape = {
  price: readonly [number, number, number];
  precipitationMm: readonly [number, number, number];
  conditions: readonly [string, string, string];
  campaign: Campaign | null;
  unavailable: readonly Source[];
};

const shapes = {
  'shelf-tag': {
    price: [18, 18, 12],
    precipitationMm: [1, 1, 1],
    conditions: ['Light rain', 'Light rain', 'Light rain'],
    campaign: { campaignId: 'C-77', discountPercent: 30, audience: 'Weekend shoppers' },
    unavailable: [],
  },
  cloudburst: {
    price: [18, 18, 18],
    precipitationMm: [1, 1, 48],
    conditions: ['Light rain', 'Light rain', 'Heavy rain'],
    campaign: null,
    unavailable: [],
  },
  'tag-and-rain': {
    price: [18, 18, 12],
    precipitationMm: [1, 1, 48],
    conditions: ['Light rain', 'Light rain', 'Heavy rain'],
    campaign: { campaignId: 'C-81', discountPercent: 15, audience: 'Loyalty members' },
    unavailable: [],
  },
  'closed-ledger': {
    price: [16, 16, 16],
    precipitationMm: [1, 1, 1],
    conditions: ['Light rain', 'Light rain', 'Light rain'],
    campaign: null,
    unavailable: [
      'read_promotions',
      'read_inventory',
      'read_weather',
      'read_orders',
      'read_comparison_sales',
    ],
  },
  'quiet-week': {
    price: [18, 18, 18],
    precipitationMm: [4, 4, 4],
    conditions: ['Light rain', 'Light rain', 'Light rain'],
    campaign: null,
    unavailable: [],
  },
} as const satisfies Record<HeldOutCaseId, Shape>;

function scope(): Packet['scope'] {
  return { ...heldOutScope };
}

function common(date: string) {
  return { productId: heldOutScope.productId, storeId: heldOutScope.storeId, date };
}

function ordersFor(caseId: HeldOutCaseId, date: string, units: number): Packet['records'] {
  const count = units / 10;
  return Array.from({ length: count }, (_, index) => ({
    ...common(date),
    kind: 'read_orders' as const,
    id: `${caseId}-order-${date}-${index}`,
    orderId: `${caseId}-order-${date}-${index}`,
    units: 10,
    cancelled: false,
  }));
}

function packetsFor(caseId: HeldOutCaseId): Packet[] {
  const shape = shapes[caseId];
  const sales: Packet = {
    source: 'read_sales',
    scope: scope(),
    availability: 'available',
    reason: null,
    records: dates.map((date, index) => {
      const units = index === 2 ? spikeUnits : priorUnits;
      const unitPrice = shape.price[index];
      return {
        ...common(date),
        kind: 'read_sales' as const,
        id: `${caseId}-sales-${index}`,
        units,
        unitPrice,
        revenue: units * unitPrice,
        channel: 'store' as const,
      };
    }),
  };
  const promotions: Packet = {
    source: 'read_promotions',
    scope: scope(),
    availability: 'available',
    reason: null,
    records: shape.campaign
      ? [
          {
            ...common(spikeDate),
            kind: 'read_promotions',
            id: `${caseId}-campaign`,
            ...shape.campaign,
          },
        ]
      : [],
  };
  const inventory: Packet = {
    source: 'read_inventory',
    scope: scope(),
    availability: 'available',
    reason: null,
    records: dates.map((date, index) => ({
      ...common(date),
      kind: 'read_inventory' as const,
      id: `${caseId}-inventory-${index}`,
      closingUnits: 200,
      receivedUnits: index === 2 ? spikeUnits : priorUnits,
      stockoutHours: 0,
    })),
  };
  const weather: Packet = {
    source: 'read_weather',
    scope: scope(),
    availability: 'available',
    reason: null,
    records: dates.map((date, index) => ({
      ...common(date),
      kind: 'read_weather' as const,
      id: `${caseId}-weather-${index}`,
      conditions: shape.conditions[index],
      precipitationMm: shape.precipitationMm[index],
      referenceDailyPrecipitationMm: 4,
      referencePeriod: 'Synthetic prior 30 days',
      temperatureC: 21,
    })),
  };
  const orders: Packet = {
    source: 'read_orders',
    scope: scope(),
    availability: 'available',
    reason: null,
    records: dates.flatMap((date, index) =>
      ordersFor(caseId, date, index === 2 ? spikeUnits : priorUnits)
    ),
  };
  const comparison: Packet = {
    source: 'read_comparison_sales',
    scope: scope(),
    availability: 'available',
    reason: null,
    records: dates.map((date, index) => ({
      ...common(date),
      kind: 'read_comparison_sales' as const,
      id: `${caseId}-comparison-${index}`,
      comparisonProductId: 'P119',
      units: 30,
    })),
  };
  const available = [sales, promotions, inventory, weather, orders, comparison];
  const unavailable: readonly Source[] = shape.unavailable;
  return available.map((packet) =>
    unavailable.includes(packet.source)
      ? {
          ...packet,
          availability: 'unavailable',
          reason: 'Records were not retained for the requested period.',
          records: [],
        }
      : packet
  );
}

export const heldOutLabels: { [K in HeldOutCaseId]: HeldOutLabel } = {
  'shelf-tag': { status: 'supported', kinds: ['promotion'] },
  cloudburst: { status: 'supported', kinds: ['weather-association'] },
  'tag-and-rain': { status: 'confounded', kinds: ['promotion', 'weather-association'] },
  'closed-ledger': { status: 'insufficient-evidence', kinds: [] },
  'quiet-week': { status: 'insufficient-evidence', kinds: [] },
};

export const heldOutCases: {
  [K in HeldOutCaseId]: { id: K; label: HeldOutLabel; packets: Packet[] };
} = {
  'shelf-tag': {
    id: 'shelf-tag',
    label: heldOutLabels['shelf-tag'],
    packets: packetsFor('shelf-tag'),
  },
  cloudburst: {
    id: 'cloudburst',
    label: heldOutLabels.cloudburst,
    packets: packetsFor('cloudburst'),
  },
  'tag-and-rain': {
    id: 'tag-and-rain',
    label: heldOutLabels['tag-and-rain'],
    packets: packetsFor('tag-and-rain'),
  },
  'closed-ledger': {
    id: 'closed-ledger',
    label: heldOutLabels['closed-ledger'],
    packets: packetsFor('closed-ledger'),
  },
  'quiet-week': {
    id: 'quiet-week',
    label: heldOutLabels['quiet-week'],
    packets: packetsFor('quiet-week'),
  },
};
